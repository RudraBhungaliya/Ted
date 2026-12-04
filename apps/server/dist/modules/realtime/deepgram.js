import { createClient, LiveTranscriptionEvents } from "@deepgram/sdk";
import { env } from "../../config/env.js";
import { REALTIME_EVENTS } from "./events.js";
import { appendInterviewerSegment, emitPartialTranscript, emitSpeechFinal, emitTranscriptEvent, trackUserSpeech, } from "./transcript.js";
import { realtimeManager } from "./manager.js";
import { saveTranscript } from "../transcript/service.js";
const deepgram = createClient(env.DEEPGRAM_API_KEY || "mock_deepgram_api_key");
const connections = new Map();
const sessionFailures = new Map();
function getChannelIndex(data) {
    const index = data.channel_index;
    if (Array.isArray(index))
        return index[0] ?? 0;
    return index ?? 0;
}
export function initializeDeepgramSession(sessionId) {
    if (connections.has(sessionId))
        return;
    if (!env.DEEPGRAM_API_KEY) {
        const socket = realtimeManager.getSocket(sessionId);
        socket?.send(JSON.stringify({
            event: REALTIME_EVENTS.ai.error,
            payload: {
                sessionId,
                message: "DEEPGRAM_API_KEY is not configured in apps/server/.env. Live speech transcription is disabled.",
            },
        }));
        return;
    }
    const connection = deepgram.listen.live({
        model: "nova-2",
        language: "en-US",
        smart_format: true,
        interim_results: true,
        punctuate: true,
        endpointing: Number(env.DEEPGRAM_ENDPOINTING_MS) || 160,
        encoding: "linear16",
        sample_rate: 16000,
        channels: 2,
        multichannel: true,
    });
    const sessionState = {
        connection,
        isOpen: false,
        queue: [],
        failures: sessionFailures.get(sessionId) ?? 0,
    };
    connection.on(LiveTranscriptionEvents.Open, () => {
        console.log("[Deepgram] Connected for session:", sessionId);
        sessionState.isOpen = true;
        sessionState.failures = 0;
        sessionFailures.set(sessionId, 0);
        while (sessionState.queue.length > 0) {
            const chunk = sessionState.queue.shift();
            if (chunk)
                connection.send(chunk);
        }
    });
    connection.on(LiveTranscriptionEvents.Transcript, async (data) => {
        const channelAlternatives = data.channel?.alternatives?.[0];
        const text = channelAlternatives?.transcript?.trim();
        const isFinal = Boolean(data.is_final);
        const channelIndex = getChannelIndex(data);
        const currentSession = realtimeManager.getSession(sessionId);
        const isMeetingMode = currentSession?.mode === "meeting";
        const micTriggersAi = Boolean(currentSession?.micTriggersAi);
        if (!text) {
            if (data.speech_final && (channelIndex === 1 || micTriggersAi)) {
                void emitSpeechFinal(sessionId);
            }
            return;
        }
        if (channelIndex === 0) {
            // CHANNEL 0 = YOUR MIC
            if (isFinal) {
                await saveTranscript(sessionId, "You", "USER", text);
                void trackUserSpeech(sessionId, text);
                if (micTriggersAi) {
                    appendInterviewerSegment(sessionId, text);
                    emitTranscriptEvent(sessionId, {
                        sessionId,
                        text,
                        speakerName: "You (Practice)",
                        speakerType: "PARTICIPANT",
                        isFinal: true,
                        triggerAi: true,
                    });
                    void emitSpeechFinal(sessionId);
                }
                else {
                    emitTranscriptEvent(sessionId, {
                        sessionId,
                        text,
                        speakerName: "You",
                        speakerType: "USER",
                        isFinal: true,
                        triggerAi: false,
                    });
                }
            }
            else if (isMeetingMode || micTriggersAi) {
                emitTranscriptEvent(sessionId, {
                    sessionId,
                    text,
                    speakerName: micTriggersAi ? "You (Practice)" : "You",
                    speakerType: micTriggersAi ? "PARTICIPANT" : "USER",
                    isFinal: false,
                    triggerAi: false,
                });
            }
            return;
        }
        if (channelIndex === 1) {
            // CHANNEL 1 = SYSTEM / SCREEN AUDIO (interviewer / meeting participant)
            const speakerName = isMeetingMode ? "Meeting Participant" : "Speaker";
            if (isFinal) {
                await saveTranscript(sessionId, speakerName, "PARTICIPANT", text);
                appendInterviewerSegment(sessionId, text);
                emitTranscriptEvent(sessionId, {
                    sessionId,
                    text,
                    speakerName,
                    speakerType: "PARTICIPANT",
                    isFinal: true,
                    triggerAi: true,
                });
                void emitSpeechFinal(sessionId);
            }
            else if (isMeetingMode) {
                emitTranscriptEvent(sessionId, {
                    sessionId,
                    text,
                    speakerName,
                    speakerType: "PARTICIPANT",
                    isFinal: false,
                    triggerAi: false,
                });
            }
            else {
                emitPartialTranscript(sessionId, text, speakerName);
            }
        }
    });
    connection.on(LiveTranscriptionEvents.Error, (error) => {
        console.error("[Deepgram] Error:", error);
        const nextFailures = (sessionFailures.get(sessionId) ?? 0) + 1;
        sessionFailures.set(sessionId, nextFailures);
        sessionState.failures = nextFailures;
    });
    connection.on(LiveTranscriptionEvents.Close, () => {
        console.log("[Deepgram] Closed for session:", sessionId);
        sessionState.isOpen = false;
        const session = realtimeManager.getSession(sessionId);
        const failures = sessionFailures.get(sessionId) ?? 0;
        if (session && failures < 4) {
            console.log("[Deepgram] Reconnecting for session:", sessionId);
            connections.delete(sessionId);
            setTimeout(() => {
                if (realtimeManager.getSession(sessionId)) {
                    initializeDeepgramSession(sessionId);
                }
            }, 1000 * Math.max(1, failures));
        }
        else if (session && failures >= 4) {
            connections.delete(sessionId);
            const socket = realtimeManager.getSocket(sessionId);
            socket?.send(JSON.stringify({
                event: REALTIME_EVENTS.ai.error,
                payload: {
                    sessionId,
                    message: "Speech transcription connection failed. Check DEEPGRAM_API_KEY and audio stream.",
                },
            }));
        }
    });
    connection.on(LiveTranscriptionEvents.UtteranceEnd, () => {
        void emitSpeechFinal(sessionId);
    });
    connections.set(sessionId, sessionState);
}
export function sendAudioToDeepgram(sessionId, audio) {
    const sessionState = connections.get(sessionId);
    if (!sessionState) {
        return;
    }
    if (sessionState.isOpen) {
        sessionState.connection.send(audio);
        return;
    }
    if (sessionState.queue.length < 50) {
        sessionState.queue.push(audio);
    }
}
export function closeDeepgramSession(sessionId) {
    sessionFailures.delete(sessionId);
    const sessionState = connections.get(sessionId);
    if (!sessionState)
        return;
    try {
        sessionState.connection.finish();
    }
    catch {
        // Ignore close errors
    }
    connections.delete(sessionId);
}
