import { db } from "../../db/client.js";
import { billingRepository } from "../billing/billing.repository.js";
import { SESSION_LIMITS } from "../../config/constants.js";
import { env } from "../../config/env.js";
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
/** Session allowance for a plan, or null when the quota is switched off. */
export function getMaxSessions(isPremium) {
    if (!env.SESSION_QUOTA_ENABLED)
        return null;
    return isPremium
        ? SESSION_LIMITS.PREMIUM.MAX_SESSIONS
        : SESSION_LIMITS.FREE.MAX_SESSIONS;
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
    const maxSessions = getMaxSessions(isPremium);
    return {
        isPremium,
        planTier: isPremium ? "PREMIUM" : "FREE",
        sessionsUsed: activeOrCompletedCount,
        maxSessions,
        remainingSessions: maxSessions === null
            ? null
            : Math.max(0, maxSessions - activeOrCompletedCount),
        maxDurationMinutes: null,
        totalSessionsLogged: usage?.totalSessions ?? activeOrCompletedCount,
        totalMinutes: usage?.totalMinutes ?? 0,
        totalTokens: usage?.totalTokens ?? 0,
    };
}
