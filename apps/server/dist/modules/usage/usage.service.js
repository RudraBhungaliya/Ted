import { db } from "../../db/client.js";
import { billingRepository } from "../billing/billing.repository.js";
import { SESSION_LIMITS } from "../../config/constants.js";
export async function incrementUsageStats(userId, delta) {
    try {
        const sessionsInc = delta.sessions ?? 0;
        const minutesInc = delta.minutes ?? 0;
        const tokensInc = delta.tokens ?? 0;
        return await db.usage.upsert({
            where: { userId },
            create: {
                userId,
                totalSessions: Math.max(0, sessionsInc),
                totalMinutes: Math.max(0, minutesInc),
                totalTokens: Math.max(0, tokensInc),
            },
            update: {
                ...(sessionsInc > 0
                    ? { totalSessions: { increment: sessionsInc } }
                    : {}),
                ...(minutesInc > 0
                    ? { totalMinutes: { increment: minutesInc } }
                    : {}),
                ...(tokensInc > 0 ? { totalTokens: { increment: tokensInc } } : {}),
            },
        });
    }
    catch (err) {
        console.warn("[Usage] Failed to increment usage stats:", err);
        return null;
    }
}
export async function getUserQuotaOverview(userId) {
    const [isPremium, usage, activeOrCompletedCount] = await Promise.all([
        billingRepository.hasActiveSubscription(userId),
        db.usage.findUnique({ where: { userId } }),
        db.session.count({
            where: {
                userId,
                status: { in: ["ACTIVE", "COMPLETED"] },
            },
        }),
    ]);
    const limits = isPremium ? SESSION_LIMITS.PREMIUM : SESSION_LIMITS.FREE;
    return {
        isPremium,
        planTier: isPremium ? "PREMIUM" : "FREE",
        sessionsUsed: activeOrCompletedCount,
        maxSessions: limits.MAX_SESSIONS,
        remainingSessions: Math.max(0, limits.MAX_SESSIONS - activeOrCompletedCount),
        maxDurationMinutes: Math.round(limits.MAX_DURATION / 60000),
        totalSessionsLogged: usage?.totalSessions ?? activeOrCompletedCount,
        totalMinutes: usage?.totalMinutes ?? 0,
        totalTokens: usage?.totalTokens ?? 0,
    };
}
