import {
  RealtimeClient,
  type RealtimeHandlers,
} from "../../lib/realtime/client";
import type { AudioEngine } from "../../lib/realtime/audio";
import { createSession, endSession } from "../session/api";
import { useInterviewStore, type AnswerStyle } from "./store";

let activeClient: RealtimeClient | null = null;
let soloModeWasAutomatic = false;

function speakerRole(
  speakerType?: "USER" | "PARTICIPANT" | "AI",
): "user" | "assistant" | "interviewer" | "ai" {
  if (speakerType === "USER") return "user";
  if (speakerType === "AI") return "ai";
  if (speakerType === "PARTICIPANT") return "interviewer";
  return "user";
}

function handleTranscript(
  text: string,
  isFinal: boolean,
  meta?: {
    speakerName?: string;
    speakerType?: "USER" | "PARTICIPANT" | "AI";
    triggerAi?: boolean;
  },
) {
  const mode = useInterviewStore.getState().sessionMode;
  const speakerName =
    meta?.speakerName ||
    (meta?.speakerType === "USER"
      ? "You"
      : meta?.speakerType === "PARTICIPANT"
        ? mode === "meeting"
          ? "Meeting Participant"
          : "Speaker"
        : "Unknown");

  if (!isFinal) {
    if (mode === "meeting" || meta?.speakerType === "PARTICIPANT") {
      useInterviewStore.getState().setPartialTranscript(text);
    }
    return;
  }

  useInterviewStore.getState().setPartialTranscript("");

  useInterviewStore.getState().addTranscriptTurn({
    role: speakerRole(meta?.speakerType),
    speakerName,
    text,
  });

  if (mode === "meeting") {
    useInterviewStore.getState().setFinalTranscript(text);
  }
}

function createHandlers(): RealtimeHandlers {
  return {
    onTranscript: handleTranscript,
    onAiToken: (token) => {
      useInterviewStore.getState().appendAiToken(token);
    },
    onAiStart: (questionKind) => {
      useInterviewStore.getState().setQuestionKind(questionKind);
      useInterviewStore.getState().setAiResponding(true);
      useInterviewStore.getState().clearAiResponse();
      useInterviewStore.getState().setError(null);
    },
    onAiEnd: () => {
      useInterviewStore.getState().setAiResponding(false);
      const finalResponse = useInterviewStore.getState().aiResponse.trim();
      if (finalResponse) {
        useInterviewStore.getState().addTranscriptTurn({
          role: "ai",
          speakerName: "TED (AI)",
          text: finalResponse,
        });
        useInterviewStore.getState().clearAiResponse();
      }
    },
    onCoaching: ({ elapsedMs, wordsPerMinute, fillers }) => {
      const now = Date.now();
      useInterviewStore.getState().setCoaching({
        startedAt: now - elapsedMs,
        lastSpokenAt: now,
        wordsPerMinute,
        fillers,
      });
    },
    onStatus: (status) => {
      useInterviewStore.getState().setStatus(status);
    },
    onError: (message) => {
      useInterviewStore.getState().setError(message);
    },
    onConnectionChange: (connected) => {
      useInterviewStore.getState().setConnected(connected);
    },
    // The server ended the session, or reconnecting failed for good.
    onClosed: () => {
      void stopInterview();
    },
  };
}

let isStarting = false;

/** `audio` is the capture that the audio check has already started. */
async function startInterview(audio?: AudioEngine) {
  if (isStarting || useInterviewStore.getState().isRecording) {
    audio?.stop();
    return;
  }
  isStarting = true;

  let client: RealtimeClient | null = null;
  let sessionId: string | null = null;

  try {
    const session = await createSession(
      useInterviewStore.getState().sessionMode === "meeting"
        ? "MEETING"
        : "INTERVIEW",
    );
    if (!session?.id) {
      throw new Error("Session creation returned no session id.");
    }
    sessionId = session.id as string;

    useInterviewStore.getState().clear();
    useInterviewStore.getState().start(sessionId);

    client = new RealtimeClient(sessionId, createHandlers(), audio);
    activeClient = client;

    await client.connect();
    const { hasSystemAudio } = await client.startStreaming();

    // Without system audio only the microphone can ask Ted anything, so turn
    // on Solo mode. Undo that again once system audio is available.
    if (!hasSystemAudio && !useInterviewStore.getState().micTriggersAi) {
      soloModeWasAutomatic = true;
      setMicTrigger(true);
    } else if (hasSystemAudio && soloModeWasAutomatic) {
      soloModeWasAutomatic = false;
      setMicTrigger(false);
    }
  } catch (err) {
    // Stopped by the user while starting: stopInterview has cleaned up.
    if (client && activeClient !== client) return;

    console.error("Interview start failed", err);
    client?.disconnect();
    audio?.stop(); // Without a client, nobody else does
    activeClient = null;
    if (sessionId) await endSession(sessionId).catch(() => {});

    const store = useInterviewStore.getState();
    store.setConnected(false);
    store.stop();
    store.setStatus("Error");
    store.setError(
      err instanceof Error ? err.message : "Interview start failed.",
    );
  } finally {
    isStarting = false;
  }
}

async function stopInterview() {
  const sessionId = useInterviewStore.getState().realtimeSessionId;

  const client = activeClient;
  activeClient = null;
  client?.disconnect();

  useInterviewStore.getState().setConnected(false);
  useInterviewStore.getState().stop();

  if (sessionId) {
    try {
      await endSession(sessionId);
    } catch (err) {
      console.error("Failed to end session", err);
    }
  }

  window.dispatchEvent(new Event("session-stopped"));

  const desktopControls = (window as any).desktopControls;
  if (desktopControls?.stopSession) {
    desktopControls.stopSession(sessionId);
  }
}

function setMicTrigger(enabled: boolean) {
  useInterviewStore.getState().setMicTriggersAi(enabled);
  activeClient?.updateConfig({ micTriggersAi: enabled });
}

if (typeof window !== "undefined") {
  // Release the microphone and tell the server when the window goes away.
  window.addEventListener("pagehide", () => {
    activeClient?.disconnect();
    activeClient = null;
  });

  // The recording state is shared between windows, but only one of them holds
  // the audio. When another window stops the session, stop capturing here.
  useInterviewStore.subscribe((state, previous) => {
    if (previous.isRecording && !state.isRecording && activeClient) {
      activeClient.disconnect();
      activeClient = null;
    }
  });
}

export const useInterview = () => {
  const handleSetMode = (mode: "interview" | "meeting") => {
    useInterviewStore.getState().setSessionMode(mode);
    if (useInterviewStore.getState().isRecording && activeClient) {
      activeClient.updateMode(mode);
    }
  };

  const handleToggleMicTrigger = (enabled: boolean) => {
    soloModeWasAutomatic = false;
    setMicTrigger(enabled);
  };

  const handleSetAnswerStyle = (style: AnswerStyle) => {
    useInterviewStore.getState().setAnswerStyle(style);
    activeClient?.updateConfig({ answerStyle: style });
  };

  const handleSendPrompt = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || !activeClient) return;
    activeClient.sendManualPrompt(trimmed);
  };

  return {
    handleStart: startInterview,
    handleStop: stopInterview,
    handleSetMode,
    handleToggleMicTrigger,
    handleSetAnswerStyle,
    handleSendPrompt,
  };
};
