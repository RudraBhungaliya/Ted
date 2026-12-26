import type { AnswerStyle, ConversationTurn } from "../ai/types.js";
import type { GoalTexts } from "../goals/context.js";

export type ConnectionPayload = {
  sessionId: string;
};

export type AudioChunkPayload = {
  sessionId: string;
  chunkId: string;
  audio: Buffer;
};

export type TranscriptPartialPayload = {
  sessionId: string;
  text: string;
};

export type TranscriptFinalPayload = {
  sessionId: string;
  text: string;
};

export type AiEndPayload = {
  sessionId: string;
};

export type SessionState = {
  sessionId: string;
  userId?: string;
  turns: ConversationTurn[];
  currentAiTokens: string[];
  pendingUserText: string;
  aiStreaming: boolean;
  mode: "interview" | "meeting";
  screenContext: string;
  micTriggersAi: boolean;
  answerStyle: AnswerStyle;
  goal: GoalTexts | null;
};
