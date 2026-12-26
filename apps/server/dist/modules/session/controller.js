import { createSession, endSession, getSessionById, getUserSessions, getActiveSessionByUserId, deleteSessionById, } from "./service.js";
import { generateSessionSummary } from "./summary.js";
export async function createSessionController(userId, mode, goalId) {
    return await createSession(userId, mode, goalId);
}
export async function endSessionController(sessionId) {
    return await endSession(sessionId);
}
export async function getSessionController(sessionId) {
    return await getSessionById(sessionId);
}
export async function getUserSessionsController(userId) {
    return await getUserSessions(userId);
}
export async function getActiveSessionController(userId) {
    return await getActiveSessionByUserId(userId);
}
export async function deleteSessionController(sessionId) {
    return await deleteSessionById(sessionId);
}
export async function regenerateSummaryController(sessionId) {
    await generateSessionSummary(sessionId);
    return await getSessionById(sessionId);
}
