import { db } from "../../db/client.js";
import { lockUser } from "../../db/locks.js";
import { BadRequestError } from "../../utils/error.js";
import { billingRepository } from "../billing/billing.repository.js";
import { getOwnedGoal } from "../goals/goal.service.js";
import { getSpeakingTotals } from "../realtime/coaching.js";
import { teardownRealtimeSession } from "../realtime/teardown.js";
import { getMaxSessions, incrementUsageStats, } from "../usage/usage.service.js";
import { generateSessionSummary } from "./summary.js";
const SAME_SPEAKER_MERGE_WINDOW_MS = 30_000;
function normalizeWords(text) {
    return text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
}
function combineTranscriptText(previous, next) {
    const left = previous.trim();
    const right = next.trim();
    if (!left)
        return right;
    if (!right)
        return left;
    if (right.startsWith(left))
        return right;
    if (left.startsWith(right))
        return left;
    const leftWords = normalizeWords(left);
    const rightWords = normalizeWords(right);
    const normalizedLeft = leftWords.join(" ");
    const normalizedRight = rightWords.join(" ");
    if (normalizedRight.startsWith(normalizedLeft)) {
        return right;
    }
    if (normalizedLeft.startsWith(normalizedRight)) {
        return left;
    }
    const maxOverlap = Math.min(leftWords.length, rightWords.length);
    for (let size = maxOverlap; size > 0; size -= 1) {
        const leftSuffix = leftWords.slice(-size).join(" ");
        const rightPrefix = rightWords.slice(0, size).join(" ");
        if (leftSuffix === rightPrefix) {
            return `${left} ${rightWords.slice(size).join(" ")}`.trim();
        }
    }
    return `${left} ${right}`.trim();
}
function mergeAdjacentTurns(turns) {
    return turns.reduce((merged, turn) => {
        const previous = merged[merged.length - 1];
        if (previous &&
            previous.role === turn.role &&
            previous.speakerName === turn.speakerName &&
            turn.timestamp - previous.timestamp <= SAME_SPEAKER_MERGE_WINDOW_MS) {
            previous.id = `${previous.id}:${turn.id}`;
            previous.text = combineTranscriptText(previous.text, turn.text);
            return merged;
        }
        merged.push({ ...turn });
        return merged;
    }, []);
}
function mapSessionTimeline(session) {
    const spokenTurns = (session?.transcripts || [])
        .filter((t) => t.speakerType !== "AI")
        .map((t) => ({
        id: t.id,
        role: (t.speakerType === "USER"
            ? "user"
            : t.speakerType === "PARTICIPANT"
                ? "interviewer"
                : "participant"),
        speakerName: t.speakerName ||
            (t.speakerType === "USER"
                ? "You"
                : t.speakerType === "PARTICIPANT"
                    ? "Interviewer"
                    : "Participant"),
        text: t.text,
        timestamp: new Date(t.createdAt).getTime(),
    }));
    const aiTurns = (session?.aiMessages || []).map((m) => ({
        id: m.id,
        role: "ai",
        speakerName: "TED (AI)",
        text: m.text,
        timestamp: new Date(m.createdAt).getTime(),
    }));
    const legacyAiTranscriptTurns = (session?.transcripts || [])
        .filter((t) => t.speakerType === "AI")
        .filter((t) => {
        const transcriptTime = new Date(t.createdAt).getTime();
        return !(session?.aiMessages || []).some((m) => {
            const messageTime = new Date(m.createdAt).getTime();
            return (m.text.trim() === t.text.trim() &&
                Math.abs(messageTime - transcriptTime) < 5000);
        });
    })
        .map((t) => ({
        id: t.id,
        role: "ai",
        speakerName: t.speakerName || "TED (AI)",
        text: t.text,
        timestamp: new Date(t.createdAt).getTime(),
    }));
    const orderedTurns = [...spokenTurns, ...aiTurns, ...legacyAiTranscriptTurns].sort((a, b) => a.timestamp - b.timestamp);
    return mergeAdjacentTurns(orderedTurns);
}
export async function createSession(userId, mode, goalId) {
    if (goalId)
        await getOwnedGoal(goalId, userId);
    const isPremium = await billingRepository.hasActiveSubscription(userId);
    const maxSessions = getMaxSessions(isPremium);
    const session = await db.$transaction(async (tx) => {
        if (maxSessions !== null) {
            // Without the lock, parallel requests could all pass the count check.
            await lockUser(tx, userId);
            const sessionCount = await tx.session.count({
                where: {
                    userId,
                    status: { in: ["COMPLETED", "ACTIVE"] },
                },
            });
            if (sessionCount >= maxSessions) {
                throw new BadRequestError(`Session limit reached. You have used ${sessionCount} of ${maxSessions} allowed sessions. Please upgrade your plan.`);
            }
        }
        return tx.session.create({ data: { userId, mode, goalId } });
    });
    void incrementUsageStats(userId, { sessions: 1 });
    return session;
}
/**
 * Completes a session and releases its realtime resources. Safe to call more
 * than once: the client's REST call, its WebSocket message and the disconnect
 * timer can overlap, but usage and the summary are only recorded once.
 */
export async function endSession(sessionId) {
    const speaking = getSpeakingTotals(sessionId); // The teardown clears it
    teardownRealtimeSession(sessionId);
    const existing = await db.session.findUnique({
        where: {
            id: sessionId,
        },
    });
    if (!existing || existing.status === "COMPLETED") {
        return existing;
    }
    if (speaking) {
        await db.sessionAnalytics.upsert({
            where: { sessionId },
            create: { sessionId, ...speaking },
            update: speaking,
        });
    }
    const now = new Date();
    const durationSeconds = Math.max(0, Math.floor((now.getTime() - existing.startedAt.getTime()) / 1000));
    const claimed = await db.session.updateMany({
        where: {
            id: sessionId,
            status: "ACTIVE",
        },
        data: {
            endedAt: now,
            status: "COMPLETED",
            durationSeconds,
        },
    });
    if (claimed.count > 0) {
        const elapsedMinutes = Math.max(1, Math.round(durationSeconds / 60));
        void incrementUsageStats(existing.userId, { minutes: elapsedMinutes });
        // Generate session summary asynchronously
        void generateSessionSummary(sessionId);
    }
    return db.session.findUnique({ where: { id: sessionId } });
}
export async function deleteSessionById(sessionId) {
    teardownRealtimeSession(sessionId);
    return db.session.delete({
        where: { id: sessionId },
    });
}
export async function getSessionById(sessionId) {
    const session = await db.session.findUnique({
        where: {
            id: sessionId,
        },
        include: {
            transcripts: {
                orderBy: {
                    createdAt: "asc",
                },
            },
            aiMessages: {
                orderBy: {
                    createdAt: "asc",
                },
            },
            analytics: true,
            summary: true,
        },
    });
    if (!session)
        return null;
    return {
        ...session,
        previousSpeaking: session.analytics?.speakingSeconds
            ? await getPreviousSpeaking(session)
            : null,
        timeline: mapSessionTimeline(session),
    };
}
const COMPARED_SESSIONS = 5;
/** Averages of the user's last sessions before this one, to show progress. */
async function getPreviousSpeaking(session) {
    const previous = await db.sessionAnalytics.findMany({
        where: {
            speakingSeconds: { gt: 0 },
            session: { userId: session.userId, startedAt: { lt: session.startedAt } },
        },
        orderBy: { session: { startedAt: "desc" } },
        take: COMPARED_SESSIONS,
    });
    if (previous.length === 0)
        return null;
    const sum = (pick) => previous.reduce((total, row) => total + (pick(row) ?? 0), 0);
    const minutes = sum((row) => row.speakingSeconds) / 60;
    return {
        sessions: previous.length,
        // Weighted by length, so a very short session does not distort it.
        wordsPerMinute: Math.round(sum((row) => (row.wordsPerMinute ?? 0) * (row.speakingSeconds ?? 0)) /
            60 /
            minutes),
        fillersPerMinute: sum((row) => row.fillerCount) / minutes,
    };
}
export async function getUserSessions(userId) {
    console.log("Fetching all session records for User ID =", userId);
    // Fetches EVERY session from the database, newest records at the top
    const sessions = await db.session.findMany({
        where: {
            userId: userId, // Ensure you filter by the user's active id context
        },
        include: {
            summary: true,
            analytics: true,
            _count: {
                select: {
                    transcripts: true,
                    aiMessages: true,
                },
            },
        },
        orderBy: {
            startedAt: "desc",
        },
    });
    return sessions;
}
export async function getActiveSessionByUserId(userId) {
    const session = await db.session.findFirst({
        where: {
            userId,
            status: "ACTIVE",
        },
        include: {
            transcripts: {
                orderBy: {
                    createdAt: "asc",
                },
            },
            aiMessages: {
                orderBy: {
                    createdAt: "asc",
                },
            },
            analytics: true,
            summary: true,
        },
    });
    if (!session)
        return null;
    return {
        ...session,
        timeline: mapSessionTimeline(session),
    };
}
