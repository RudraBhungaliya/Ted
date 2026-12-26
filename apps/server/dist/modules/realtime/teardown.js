import { closeDeepgramSession } from "./deepgram.js";
import { REALTIME_EVENTS } from "./events.js";
import { realtimeManager } from "./manager.js";
import { clearTranscriptState } from "./transcript.js";
/**
 * Releases everything a live session holds: timers, the Deepgram stream, a
 * running AI request and the client socket. Does nothing for sessions that are
 * not live. The client is told, so it can turn its microphone off when the
 * session was ended from somewhere else.
 */
export function teardownRealtimeSession(sessionId) {
    const socket = realtimeManager.getSocket(sessionId);
    realtimeManager.cancelDisconnectTimer(sessionId);
    closeDeepgramSession(sessionId);
    clearTranscriptState(sessionId);
    realtimeManager.removeSession(sessionId);
    if (socket?.readyState === 1) {
        socket.send(JSON.stringify({
            event: REALTIME_EVENTS.session.end,
            payload: { sessionId },
        }));
        socket.close(1000, "Session ended");
    }
}
