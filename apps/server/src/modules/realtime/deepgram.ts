import { createClient, LiveTranscriptionEvents } from "@deepgram/sdk";
import { env } from "../../config/env.js";
import { REALTIME_EVENTS } from "./events.js";
import {
  appendInterviewerSegment,
  emitCoaching,
  emitPartialTranscript,
  emitSpeechFinal,
  emitTranscriptEvent,
  trackUserSpeech,
} from "./transcript.js";
import { realtimeManager } from "./manager.js";
import {
  removeHesitations,
  trackAnswer,
  trackInterviewerSpeech,
} from "./coaching.js";
import { saveTranscript } from "../transcript/service.js";

/** Turns an API URL such as https://api.deepgram.com/v1 into its ws origin. */
function toWebSocketOrigin(apiUrl: string): string {
  return new URL(apiUrl).origin.replace(/^http/, "ws");
}

// The SDK reads the URL from `global`; it ignores one set under `listen`.
const deepgram = createClient(env.DEEPGRAM_API_KEY || "not_configured", {
  global: {
    websocket: {
      options: { url: toWebSocketOrigin(env.DEEPGRAM_API_BASE_URL) },
    },
  },
});

// Deepgram closes a stream after about 10 seconds without data, for example
// while the user is still answering the browser's microphone prompt.
const KEEP_ALIVE_INTERVAL_MS = 5000;
const STABLE_CONNECTION_MS = 30_000;
const MAX_FAILURES = 4;
const CHECK_TIMEOUT_MS = 5000;

const LIVE_OPTIONS = {
  model: "nova-2",
  language: "en-US",
  smart_format: true,
  interim_results: true,
  punctuate: true,
  // Deepgram drops "um" and "uh" otherwise. The coaching counts them, and
  // removeHesitations() takes them out of everything else.
  filler_words: true,
  endpointing: Number(env.DEEPGRAM_ENDPOINTING_MS) || 160,
  encoding: "linear16",
  sample_rate: 16000,
  channels: 2,
  multichannel: true,
};

export type DeepgramCheck =
  | { ok: true; latencyMs: number }
  | { ok: false; message: string };

/** Opens a stream like a session does and measures how long that takes. */
export function checkDeepgramConnection(): Promise<DeepgramCheck> {
  if (!env.DEEPGRAM_API_KEY) {
    return Promise.resolve({
      ok: false,
      message: "DEEPGRAM_API_KEY is not configured on the server.",
    });
  }

  return new Promise((resolve) => {
    const startedAt = Date.now();
    const connection = deepgram.listen.live(LIVE_OPTIONS);
    let settled = false;

    const finish = (result: DeepgramCheck) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
      try {
        connection.disconnect();
      } catch {
        // Ignore close errors
      }
    };
    const fail = () =>
      finish({
        ok: false,
        message:
          "The speech service refused the connection. Check DEEPGRAM_API_KEY.",
      });

    const timer = setTimeout(
      () =>
        finish({ ok: false, message: "The speech service did not respond." }),
      CHECK_TIMEOUT_MS,
    );
    connection.on(LiveTranscriptionEvents.Open, () =>
      finish({ ok: true, latencyMs: Date.now() - startedAt }),
    );
    connection.on(LiveTranscriptionEvents.Error, fail);
    connection.on(LiveTranscriptionEvents.Close, fail);
  });
}

/** Seconds between the start of the first and the end of the last word. */
function getSpokenSeconds(words?: Array<{ start: number; end: number }>) {
  if (!words?.length) return 0;
  return words[words.length - 1]!.end - words[0]!.start;
}

interface DeepgramSession {
  connection: ReturnType<ReturnType<typeof createClient>["listen"]["live"]>;
  isOpen: boolean;
  closed: boolean;
  openedAt: number;
  keepAlive?: NodeJS.Timeout;
  queue: Buffer[];
}

const connections = new Map<string, DeepgramSession>();
const sessionFailures = new Map<string, number>();

function getChannelIndex(data: { channel_index?: number | number[] }) {
  const index = data.channel_index;
  if (Array.isArray(index)) return index[0] ?? 0;
  return index ?? 0;
}

export function initializeDeepgramSession(sessionId: string) {
  if (connections.has(sessionId)) return;

  if (!env.DEEPGRAM_API_KEY) {
    const socket = realtimeManager.getSocket(sessionId);
    socket?.send(
      JSON.stringify({
        event: REALTIME_EVENTS.ai.error,
        payload: {
          sessionId,
          message:
            "DEEPGRAM_API_KEY is not configured in apps/server/.env. Live speech transcription is disabled.",
        },
      }),
    );
    return;
  }

  const connection = deepgram.listen.live(LIVE_OPTIONS);

  const sessionState: DeepgramSession = {
    connection,
    isOpen: false,
    closed: false,
    openedAt: 0,
    queue: [],
  };

  connection.on(LiveTranscriptionEvents.Open, () => {
    if (sessionState.closed) {
      // The session ended while this connection was still being set up.
      connection.disconnect();
      return;
    }

    console.log("[Deepgram] Connected for session:", sessionId);
    sessionState.isOpen = true;
    sessionState.openedAt = Date.now();
    sessionState.keepAlive = setInterval(
      () => connection.keepAlive(),
      KEEP_ALIVE_INTERVAL_MS,
    );

    while (sessionState.queue.length > 0) {
      const chunk = sessionState.queue.shift();
      if (chunk) connection.send(chunk as unknown as ArrayBuffer);
    }
  });

  const handleTranscript = async (data: any) => {
    const channelAlternatives = data.channel?.alternatives?.[0];
    const spokenText = channelAlternatives?.transcript?.trim() ?? "";
    const text = removeHesitations(spokenText);
    const isFinal = Boolean(data.is_final);
    const channelIndex = getChannelIndex(data);
    const currentSession = realtimeManager.getSession(sessionId);
    const isMeetingMode = currentSession?.mode === "meeting";
    const micTriggersAi = Boolean(currentSession?.micTriggersAi);

    if (spokenText && channelIndex === 0) {
      emitCoaching(
        sessionId,
        trackAnswer(sessionId, {
          text: spokenText,
          isFinal,
          spokenSeconds: getSpokenSeconds(channelAlternatives.words),
        }),
      );
    } else if (isFinal && channelIndex === 1) {
      trackInterviewerSpeech(sessionId, text);
    }

    if (!text) {
      if (data.speech_final && (channelIndex === 1 || micTriggersAi)) {
        emitSpeechFinal(sessionId);
      }
      return;
    }

    if (channelIndex === 0) {
      // CHANNEL 0 = YOUR MIC
      if (isFinal) {
        await saveTranscript(sessionId, "You", "USER", text);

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
          emitSpeechFinal(sessionId);
        } else {
          trackUserSpeech(sessionId, text);
          emitTranscriptEvent(sessionId, {
            sessionId,
            text,
            speakerName: "You",
            speakerType: "USER",
            isFinal: true,
            triggerAi: false,
          });
        }
      } else if (isMeetingMode || micTriggersAi) {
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

        emitSpeechFinal(sessionId);
      } else if (isMeetingMode) {
        emitTranscriptEvent(sessionId, {
          sessionId,
          text,
          speakerName,
          speakerType: "PARTICIPANT",
          isFinal: false,
          triggerAi: false,
        });
      } else {
        emitPartialTranscript(sessionId, text, speakerName);
      }
    }
  };

  connection.on(LiveTranscriptionEvents.Transcript, (data: any) => {
    // The session row can be deleted while a last transcript is in flight. An
    // unhandled rejection here would take the whole server down.
    handleTranscript(data).catch((err) => {
      console.error("[Deepgram] Failed to handle transcript:", err);
    });
  });

  connection.on(LiveTranscriptionEvents.Error, (error: any) => {
    if (sessionState.closed) return;
    // A Close event always follows and decides about reconnecting.
    console.error("[Deepgram] Error:", error?.message ?? error);
  });

  connection.on(LiveTranscriptionEvents.Close, () => {
    clearInterval(sessionState.keepAlive);
    sessionState.isOpen = false;
    if (sessionState.closed) return;

    sessionState.closed = true;
    connections.delete(sessionId);
    if (!realtimeManager.getSession(sessionId)) return;

    const wasStable =
      sessionState.openedAt > 0 &&
      Date.now() - sessionState.openedAt > STABLE_CONNECTION_MS;
    const failures = wasStable ? 1 : (sessionFailures.get(sessionId) ?? 0) + 1;
    sessionFailures.set(sessionId, failures);

    if (failures < MAX_FAILURES) {
      console.log("[Deepgram] Reconnecting for session:", sessionId);
      setTimeout(() => {
        // Skip when the session ended or its client is gone; a returning
        // client opens a new stream itself.
        if (realtimeManager.getSocket(sessionId)?.readyState === 1) {
          initializeDeepgramSession(sessionId);
        }
      }, 1000 * failures);
      return;
    }

    realtimeManager.getSocket(sessionId)?.send(
      JSON.stringify({
        event: REALTIME_EVENTS.ai.error,
        payload: {
          sessionId,
          message:
            "Speech transcription connection failed. Check DEEPGRAM_API_KEY and audio stream.",
        },
      }),
    );
  });

  connection.on(LiveTranscriptionEvents.UtteranceEnd, () => {
    emitSpeechFinal(sessionId);
  });

  connections.set(sessionId, sessionState);
}

export function sendAudioToDeepgram(sessionId: string, audio: Buffer) {
  const sessionState = connections.get(sessionId);
  if (!sessionState) {
    return;
  }

  if (sessionState.isOpen) {
    sessionState.connection.send(audio as unknown as ArrayBuffer);
    return;
  }

  if (sessionState.queue.length < 50) {
    sessionState.queue.push(audio);
  }
}

export function closeDeepgramSession(sessionId: string) {
  sessionFailures.delete(sessionId);
  const sessionState = connections.get(sessionId);
  if (!sessionState) return;

  connections.delete(sessionId);
  sessionState.closed = true;
  sessionState.queue = [];
  clearInterval(sessionState.keepAlive);

  try {
    if (sessionState.isOpen) sessionState.connection.requestClose();
    // requestClose only asks Deepgram to finish. Also close our end, which
    // covers connections that are still being opened.
    sessionState.connection.disconnect();
  } catch {
    // Ignore close errors
  }
}
