import { RealtimeClient } from "../../lib/realtime/client";
import { useInterviewStore } from "./store";
import { getSession } from "../../lib/api/session";
import { getApiOrigin, getAuthHeaders } from "../../lib/api/client";

const API_URL = getApiOrigin();

let activeClient: RealtimeClient | null = null;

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

function connectHandlers() {
  return {
    onTranscript: handleTranscript,
    onAiToken: (token: string) => {
      useInterviewStore.getState().appendAiToken(token);
    },
    onAiStart: () => {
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
    onStatus: (status: string) => {
      useInterviewStore.getState().setStatus(status);
    },
    onError: (message: string) => {
      useInterviewStore.getState().setError(message);
    },
  };
}

async function startInterview() {
  if (useInterviewStore.getState().isRecording) {
    return;
  }
  try {
    const currentMode = useInterviewStore.getState().sessionMode;

    const response = await fetch(`${API_URL}/api/session/create`, {
      method: "POST",
      credentials: "include",
      headers: getAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        mode: currentMode === "meeting" ? "MEETING" : "INTERVIEW",
      }),
    });

    if (!response.ok) {
      let errorMessage = "Failed to create session.";
      try {
        const errJson = await response.json();
        if (errJson && errJson.message) {
          errorMessage = errJson.message;
        }
      } catch {}
      throw new Error(errorMessage);
    }

    const data = await response.json();
    const realtimeSessionId = data?.session?.id;

    if (!realtimeSessionId) {
      throw new Error("Session creation returned no session id.");
    }

    useInterviewStore.getState().clear();
    useInterviewStore.getState().start(realtimeSessionId);

    try {
      const sessionData = await getSession(realtimeSessionId);
      const mappedHistory = (sessionData.timeline || []).map((t: any) => ({
        id: t.id,
        role: t.role,
        speakerName: t.speakerName,
        text: t.text,
      }));
      useInterviewStore.getState().setHistory(mappedHistory);
    } catch (err) {
      console.warn("Failed to load initial session timeline:", err);
    }

    const handlers = connectHandlers();
    const client = new RealtimeClient();
    activeClient = client;

    await client.connect(
      realtimeSessionId,
      handlers.onTranscript,
      handlers.onAiToken,
      handlers.onAiStart,
      handlers.onAiEnd,
      handlers.onStatus,
      handlers.onError,
    );

    useInterviewStore.getState().setConnected(true);
    const audioResult = await client.startStreaming();
    if (!audioResult.hasSystemAudio) {
      // Automatically turn on Solo Mic Practice if no system audio was shared so solo users get immediate help
      useInterviewStore.getState().setMicTriggersAi(true);
      client.updateConfig({ micTriggersAi: true });
    }
  } catch (err) {
    console.error("Interview start failed", err);
    useInterviewStore
      .getState()
      .setError(err instanceof Error ? err.message : "Interview start failed.");
    useInterviewStore.getState().setStatus("Error");
    useInterviewStore.getState().setConnected(false);

    const sessionId = useInterviewStore.getState().realtimeSessionId;
    if (sessionId) {
      try {
        await fetch(`${API_URL}/api/session/end/${sessionId}`, {
          method: "POST",
          credentials: "include",
          headers: getAuthHeaders(),
        });
      } catch {}
    }

    useInterviewStore.getState().stop();
  }
}

async function stopInterview() {
  const sessionId = useInterviewStore.getState().realtimeSessionId;

  activeClient?.disconnect();
  activeClient = null;

  useInterviewStore.getState().setConnected(false);
  useInterviewStore.getState().stop();

  if (sessionId) {
    try {
      await fetch(`${API_URL}/api/session/end/${sessionId}`, {
        method: "POST",
        credentials: "include",
        headers: getAuthHeaders(),
      });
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

export const useInterview = () => {
  const handleSetMode = (mode: "interview" | "meeting") => {
    useInterviewStore.getState().setSessionMode(mode);
    if (useInterviewStore.getState().isRecording && activeClient) {
      activeClient.updateMode(mode);
    }
  };

  const handleToggleMicTrigger = (enabled: boolean) => {
    useInterviewStore.getState().setMicTriggersAi(enabled);
    if (activeClient) {
      activeClient.updateConfig({ micTriggersAi: enabled });
    }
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
    handleSendPrompt,
  };
};
