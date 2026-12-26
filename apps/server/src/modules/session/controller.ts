import {
    createSession,
    endSession,
    getSessionById,
    getUserSessions,
    getActiveSessionByUserId,
    deleteSessionById,
} from "./service.js";
import { generateSessionSummary } from "./summary.js";

export async function createSessionController(
    userId : string,
    mode : "INTERVIEW" | "MEETING",
    goalId? : string,
){
    return await createSession(
        userId,
        mode,
        goalId,
    );
}

export async function endSessionController(
    sessionId : string,
){
    return await endSession(
        sessionId,
    );
}

export async function getSessionController(
    sessionId : string,
){
    return await getSessionById(
        sessionId,
    );
}

export async function getUserSessionsController(
    userId : string,
){
    return await getUserSessions(
        userId,
    );
}

export async function getActiveSessionController(
    userId : string,
){
    return await getActiveSessionByUserId(
        userId,
    );
}

export async function deleteSessionController(
    sessionId : string,
){
    return await deleteSessionById(sessionId);
}

export async function regenerateSummaryController(
    sessionId : string,
){
    await generateSessionSummary(sessionId);
    return await getSessionById(sessionId);
}
