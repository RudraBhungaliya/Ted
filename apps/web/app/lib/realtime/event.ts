import type { QuestionKind } from "../../features/interview/store";

/** Mirrors apps/server/src/modules/realtime/coaching.ts. */
export type CoachingUpdate = {
  elapsedMs: number;
  wordsPerMinute: number | null;
  fillers: number;
};

export const REALTIME_EVENTS = {
  connection: {
    connected: "connection.connected",
    disconnected: "connection.disconnected",
    error: "connection.error",
  },
  session: {
    start: "session.start",
    end: "session.end",
    updateMode: "session.updateMode",
    updateConfig: "session.updateConfig",
  },
  audio: {
    chunk: "audio.chunk",
  },
  transcript: {
    partial: "transcript.partial",
    final: "transcript.final",
  },
  coaching: {
    update: "coaching.update",
  },
  ai: {
    start: "ai.start",
    token: "ai.token",
    end: "ai.end",
    error: "ai.error",
    interrupt: "ai.interupt",
    prompt: "ai.prompt",
  },
} as const;

export type RealtimeInboundMessage = {
  event: string;
  payload?: {
    sessionId?: string;
    text?: string;
    token?: string;
    message?: string;
    speakerName?: string;
    speakerType?: "USER" | "PARTICIPANT" | "AI";
    triggerAi?: boolean;
    questionKind?: QuestionKind | null;
    coaching?: CoachingUpdate;
  };
};
