import { db } from "../../db/client.js";
import { REALTIME_EVENTS } from "./events.js";
import { realtimeManager } from "./manager.js";
import { closeDeepgramSession, initializeDeepgramSession, sendAudioToDeepgram, } from "./deepgram.js";
import { triggerManualAiPrompt } from "./transcript.js";
import { SESSION_LIMITS } from "../../config/constants.js";
import { billingRepository } from "../billing/billing.repository.js";
import { endSession } from "../session/service.js";
import { ACCESS_COOKIE } from "../../lib/cookies.js";
import { verifyToken } from "../../lib/jwt.js";
const disconnectTimers = new Map();
const durationTimers = new Map();
function extractSocketUserId(request) {
    try {
        let token = request.cookies?.[ACCESS_COOKIE];
        if (!token) {
            const query = request.query;
            if (query?.token)
                token = query.token;
        }
        if (!token && request.headers.authorization) {
            const parts = request.headers.authorization.split(" ");
            if (parts.length === 2 && parts[0].toLowerCase() === "bearer") {
                token = parts[1];
            }
        }
        if (!token)
            return null;
        const payload = verifyToken(token);
        return payload.userId;
    }
    catch {
        return null;
    }
}
export async function realtimeGateway(app) {
    console.log("Realtime gateway registered");
    app.get("/realtime", {
        websocket: true,
    }, (socket, request) => {
        const socketUserId = extractSocketUserId(request);
        console.log("Socket connected", socketUserId ? `(user ${socketUserId})` : "(unauthenticated)");
        let activeSessionId = null;
        socket.on("message", async (rawMessage, isBinary) => {
            try {
                if (isBinary) {
                    if (!activeSessionId) {
                        return;
                    }
                    const audio = Buffer.isBuffer(rawMessage)
                        ? rawMessage
                        : rawMessage instanceof ArrayBuffer
                            ? Buffer.from(new Uint8Array(rawMessage))
                            : Buffer.from(rawMessage);
                    sendAudioToDeepgram(activeSessionId, audio);
                    return;
                }
                const message = JSON.parse(rawMessage.toString());
                const { event, payload } = message;
                if (event === REALTIME_EVENTS.session.start) {
                    const sessionId = payload?.sessionId;
                    if (!sessionId) {
                        socket.send(JSON.stringify({
                            event: REALTIME_EVENTS.connection.error,
                            payload: { message: "sessionId is required." },
                        }));
                        return;
                    }
                    const dbSession = await db.session.findUnique({
                        where: { id: sessionId },
                        include: { user: true },
                    });
                    if (!dbSession) {
                        socket.send(JSON.stringify({
                            event: REALTIME_EVENTS.connection.error,
                            payload: { message: "Session not found." },
                        }));
                        socket.close();
                        return;
                    }
                    if (socketUserId && dbSession.userId !== socketUserId) {
                        socket.send(JSON.stringify({
                            event: REALTIME_EVENTS.connection.error,
                            payload: { message: "Forbidden: session belongs to another user." },
                        }));
                        socket.close();
                        return;
                    }
                    activeSessionId = sessionId;
                    const mode = payload.mode === "meeting" ? "meeting" : "interview";
                    const micTriggersAi = Boolean(payload?.micTriggersAi);
                    const pendingTimer = disconnectTimers.get(sessionId);
                    if (pendingTimer) {
                        clearTimeout(pendingTimer);
                        disconnectTimers.delete(sessionId);
                        console.log("Graceful reconnect within window:", sessionId);
                    }
                    // Enforce duration limits
                    const isPremium = await billingRepository.hasActiveSubscription(dbSession.userId);
                    const maxDuration = isPremium
                        ? SESSION_LIMITS.PREMIUM.MAX_DURATION
                        : SESSION_LIMITS.FREE.MAX_DURATION;
                    const elapsed = Date.now() - dbSession.startedAt.getTime();
                    const remaining = maxDuration - elapsed;
                    if (remaining <= 0) {
                        console.log("Session duration limit already reached:", sessionId);
                        socket.send(JSON.stringify({
                            event: REALTIME_EVENTS.connection.error,
                            payload: {
                                message: "Session duration limit reached. Please upgrade to Premium.",
                            },
                        }));
                        socket.close();
                        try {
                            if (dbSession.status === "ACTIVE") {
                                await endSession(sessionId);
                            }
                        }
                        catch (dbErr) {
                            console.error("Failed to force-end session in DB:", dbErr);
                        }
                        return;
                    }
                    const existingDurationTimer = durationTimers.get(sessionId);
                    if (existingDurationTimer) {
                        clearTimeout(existingDurationTimer);
                        durationTimers.delete(sessionId);
                    }
                    const limitTimer = setTimeout(async () => {
                        console.log("Force-ending session due to duration limit:", sessionId);
                        try {
                            socket.send(JSON.stringify({
                                event: REALTIME_EVENTS.connection.error,
                                payload: {
                                    message: "Session duration limit reached. Please upgrade to Premium.",
                                },
                            }));
                            socket.close();
                        }
                        catch (err) {
                            console.error("Error ending websocket session after duration timeout:", err);
                        }
                        try {
                            await endSession(sessionId);
                        }
                        catch (err) {
                            console.error("Error marking session as ended in database:", err);
                        }
                        durationTimers.delete(sessionId);
                    }, remaining);
                    durationTimers.set(sessionId, limitTimer);
                    try {
                        await db.session.update({
                            where: { id: sessionId },
                            data: {
                                mode: mode === "meeting" ? "MEETING" : "INTERVIEW",
                            },
                        });
                    }
                    catch (dbErr) {
                        console.error("Failed to update session mode in DB:", dbErr);
                    }
                    const restored = await realtimeManager.restoreSession(sessionId, mode);
                    if (!restored) {
                        realtimeManager.createSession(sessionId, mode, dbSession.userId);
                    }
                    const state = realtimeManager.getSession(sessionId);
                    if (state) {
                        state.mode = mode;
                        state.micTriggersAi = micTriggersAi;
                    }
                    realtimeManager.attachSocket(sessionId, socket);
                    initializeDeepgramSession(sessionId);
                    socket.send(JSON.stringify({
                        event: REALTIME_EVENTS.connection.connected,
                        payload: { sessionId },
                    }));
                    console.log("Session started/resumed:", sessionId, "Mode:", mode);
                }
                if (event === REALTIME_EVENTS.session.updateMode &&
                    activeSessionId) {
                    const mode = payload?.mode === "meeting" ? "meeting" : "interview";
                    const sessionState = realtimeManager.getSession(activeSessionId);
                    if (sessionState) {
                        sessionState.mode = mode;
                    }
                    try {
                        await db.session.update({
                            where: { id: activeSessionId },
                            data: {
                                mode: mode === "meeting" ? "MEETING" : "INTERVIEW",
                            },
                        });
                    }
                    catch (dbErr) {
                        console.error("Failed to update mode in DB on updateMode event:", dbErr);
                    }
                }
                if (event === REALTIME_EVENTS.session.updateConfig &&
                    activeSessionId) {
                    if (typeof payload?.micTriggersAi === "boolean") {
                        realtimeManager.setMicTriggersAi(activeSessionId, payload.micTriggersAi);
                    }
                }
                if (event === REALTIME_EVENTS.ai.prompt && activeSessionId) {
                    const text = String(payload?.text ?? "").trim();
                    if (text) {
                        void triggerManualAiPrompt(activeSessionId, text);
                    }
                }
                if (event === REALTIME_EVENTS.session.end && activeSessionId) {
                    const sid = activeSessionId;
                    const pendingTimer = disconnectTimers.get(sid);
                    if (pendingTimer) {
                        clearTimeout(pendingTimer);
                        disconnectTimers.delete(sid);
                    }
                    const durationTimer = durationTimers.get(sid);
                    if (durationTimer) {
                        clearTimeout(durationTimer);
                        durationTimers.delete(sid);
                    }
                    closeDeepgramSession(sid);
                    realtimeManager.removeSession(sid);
                    activeSessionId = null;
                    try {
                        const current = await db.session.findUnique({
                            where: { id: sid },
                        });
                        if (current && current.status === "ACTIVE") {
                            await endSession(sid);
                        }
                    }
                    catch (err) {
                        console.error("Failed to finalize session on WS end:", err);
                    }
                    console.log("Session ended:", sid);
                }
            }
            catch (err) {
                console.error("Gateway error:", err);
                socket.send(JSON.stringify({
                    event: REALTIME_EVENTS.connection.error,
                    payload: { message: "Invalid realtime message" },
                }));
            }
        });
        socket.on("close", () => {
            console.log("Socket disconnected:", activeSessionId);
            if (activeSessionId) {
                const sessionId = activeSessionId;
                const durationTimer = durationTimers.get(sessionId);
                if (durationTimer) {
                    clearTimeout(durationTimer);
                    durationTimers.delete(sessionId);
                }
                const timer = setTimeout(async () => {
                    disconnectTimers.delete(sessionId);
                    console.log("Grace period expired, cleaning up session:", sessionId);
                    closeDeepgramSession(sessionId);
                    realtimeManager.removeSession(sessionId);
                    try {
                        const current = await db.session.findUnique({
                            where: { id: sessionId },
                        });
                        if (current && current.status === "ACTIVE") {
                            await endSession(sessionId);
                        }
                    }
                    catch (err) {
                        console.error("Error ending orphaned session after disconnect:", err);
                    }
                }, 15000);
                disconnectTimers.set(sessionId, timer);
            }
        });
    });
}
