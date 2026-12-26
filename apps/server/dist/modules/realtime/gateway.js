import { db } from "../../db/client.js";
import { env } from "../../config/env.js";
import { isAllowedOrigin } from "../../config/cors.js";
import { REALTIME_EVENTS } from "./events.js";
import { realtimeManager } from "./manager.js";
import { closeDeepgramSession, initializeDeepgramSession, sendAudioToDeepgram, } from "./deepgram.js";
import { resumePendingQuestion, triggerManualAiPrompt, } from "./transcript.js";
import { isAnswerStyle } from "../ai/types.js";
import { endSession } from "../session/service.js";
import { ACCESS_COOKIE } from "../../lib/cookies.js";
import { authenticateAccessToken, readBearerToken, } from "../../middleware/auth.js";
// Application close codes. The web client does not reconnect after these.
const CLOSE_REPLACED = 4000;
const CLOSE_UNAUTHORIZED = 4401;
const CLOSE_REJECTED = 4403;
// Interleaved stereo Linear-16: 2 channels x 2 bytes.
const BYTES_PER_AUDIO_FRAME = 4;
/** Returns the user id, or null when the socket has no valid access token. */
async function authenticateSocket(request) {
    const query = request.query;
    const token = request.cookies?.[ACCESS_COOKIE] ?? query?.token ?? readBearerToken(request);
    if (!token)
        return null;
    try {
        return (await authenticateAccessToken(token)).userId;
    }
    catch {
        return null;
    }
}
function sendEvent(socket, event, payload) {
    if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify({ event, payload }));
    }
}
function rejectSocket(socket, message, code) {
    sendEvent(socket, REALTIME_EVENTS.connection.error, { message });
    socket.close(code, message);
}
function startDisconnectTimer(sessionId) {
    // Deepgram drops idle streams, so do not hold one open while nobody is
    // sending audio. A reconnect opens a new one.
    closeDeepgramSession(sessionId);
    realtimeManager.startDisconnectTimer(sessionId, env.REALTIME_DISCONNECT_GRACE_MS, () => {
        console.log("Grace period expired, ending session:", sessionId);
        endSession(sessionId).catch((err) => {
            console.error("Error ending orphaned session after disconnect:", err);
        });
    });
}
async function updateSessionMode(sessionId, mode) {
    try {
        await db.session.update({
            where: { id: sessionId },
            data: { mode: mode === "meeting" ? "MEETING" : "INTERVIEW" },
        });
    }
    catch (err) {
        console.error("Failed to update session mode in DB:", err);
    }
}
export async function realtimeGateway(app) {
    app.get("/realtime", {
        websocket: true,
    }, (socket, request) => {
        const authentication = isAllowedOrigin(request.headers.origin)
            ? authenticateSocket(request)
            : Promise.resolve(null);
        let activeSessionId = null;
        async function handleSessionStart(payload) {
            const userId = await authentication;
            if (!userId) {
                rejectSocket(socket, "Unauthorized. Please sign in again.", CLOSE_UNAUTHORIZED);
                return;
            }
            const sessionId = payload?.sessionId;
            if (typeof sessionId !== "string" || !sessionId) {
                rejectSocket(socket, "sessionId is required.", CLOSE_REJECTED);
                return;
            }
            if (activeSessionId && activeSessionId !== sessionId) {
                rejectSocket(socket, "This connection already belongs to another session.", CLOSE_REJECTED);
                return;
            }
            const dbSession = await db.session.findUnique({
                where: { id: sessionId },
                select: { userId: true, status: true },
            });
            if (!dbSession) {
                rejectSocket(socket, "Session not found.", CLOSE_REJECTED);
                return;
            }
            if (dbSession.userId !== userId) {
                rejectSocket(socket, "Forbidden: session belongs to another user.", CLOSE_REJECTED);
                return;
            }
            if (dbSession.status !== "ACTIVE") {
                rejectSocket(socket, "This session has already ended. Please start a new one.", CLOSE_REJECTED);
                return;
            }
            const mode = payload.mode === "meeting" ? "meeting" : "interview";
            await updateSessionMode(sessionId, mode);
            if (!(await realtimeManager.restoreSession(sessionId))) {
                rejectSocket(socket, "Session not found.", CLOSE_REJECTED);
                return;
            }
            // No awaits from here on, so another connection cannot interleave.
            const state = realtimeManager.getSession(sessionId);
            state.mode = mode;
            state.micTriggersAi = Boolean(payload.micTriggersAi);
            if (isAnswerStyle(payload.answerStyle)) {
                state.answerStyle = payload.answerStyle;
            }
            const previousSocket = realtimeManager.getSocket(sessionId);
            realtimeManager.attachSocket(sessionId, socket);
            activeSessionId = sessionId;
            if (previousSocket && previousSocket !== socket) {
                previousSocket.close(CLOSE_REPLACED, "Replaced by a new connection");
            }
            if (socket.readyState !== socket.OPEN) {
                startDisconnectTimer(sessionId);
                return;
            }
            realtimeManager.cancelDisconnectTimer(sessionId);
            initializeDeepgramSession(sessionId);
            sendEvent(socket, REALTIME_EVENTS.connection.connected, { sessionId });
            // The client drops a half-streamed answer when its socket closes, so
            // replay what it missed. The rest follows as regular tokens.
            if (state.aiStreaming) {
                sendEvent(socket, REALTIME_EVENTS.ai.start, {
                    sessionId,
                    questionKind: state.questionKind,
                });
                sendEvent(socket, REALTIME_EVENTS.ai.token, {
                    sessionId,
                    token: state.currentAiTokens.join(""),
                });
            }
            else {
                resumePendingQuestion(sessionId);
            }
        }
        async function handleEvent(event, payload) {
            if (event === REALTIME_EVENTS.session.start) {
                await handleSessionStart(payload);
                return;
            }
            if (!activeSessionId)
                return;
            const sessionId = activeSessionId;
            switch (event) {
                case REALTIME_EVENTS.session.updateMode: {
                    const mode = payload?.mode === "meeting" ? "meeting" : "interview";
                    const state = realtimeManager.getSession(sessionId);
                    if (state)
                        state.mode = mode;
                    await updateSessionMode(sessionId, mode);
                    break;
                }
                case REALTIME_EVENTS.session.updateConfig: {
                    const state = realtimeManager.getSession(sessionId);
                    if (state && isAnswerStyle(payload?.answerStyle)) {
                        state.answerStyle = payload.answerStyle;
                    }
                    if (typeof payload?.micTriggersAi === "boolean") {
                        realtimeManager.setMicTriggersAi(sessionId, payload.micTriggersAi);
                    }
                    break;
                }
                case REALTIME_EVENTS.ai.prompt:
                    // Not awaited: later messages must not wait for the answer.
                    triggerManualAiPrompt(sessionId, String(payload?.text ?? "")).catch((err) => console.error("Manual prompt failed:", err));
                    break;
                case REALTIME_EVENTS.session.end:
                    activeSessionId = null;
                    await endSession(sessionId);
                    break;
            }
        }
        // Handlers await the database, so run them one at a time to keep the
        // order in which the client sent its messages.
        let queue = Promise.resolve();
        socket.on("message", (rawMessage, isBinary) => {
            if (isBinary) {
                // A misaligned chunk would shift every later sample to the wrong
                // byte or channel, so drop it.
                if (activeSessionId &&
                    rawMessage.length > 0 &&
                    rawMessage.length % BYTES_PER_AUDIO_FRAME === 0) {
                    sendAudioToDeepgram(activeSessionId, rawMessage);
                }
                return;
            }
            queue = queue.then(async () => {
                let message;
                try {
                    message = JSON.parse(rawMessage.toString());
                }
                catch {
                    sendEvent(socket, REALTIME_EVENTS.connection.error, {
                        message: "Invalid realtime message",
                    });
                    return;
                }
                try {
                    await handleEvent(message.event, message.payload);
                }
                catch (err) {
                    console.error("Gateway error:", err);
                    sendEvent(socket, REALTIME_EVENTS.connection.error, {
                        message: "The server could not process a realtime message.",
                    });
                }
            });
        });
        socket.on("error", (err) => {
            console.warn("Realtime socket error:", err.message);
        });
        socket.on("close", () => {
            // A replaced socket must not end the session of its successor.
            if (activeSessionId &&
                realtimeManager.getSocket(activeSessionId) === socket) {
                startDisconnectTimer(activeSessionId);
            }
        });
    });
}
