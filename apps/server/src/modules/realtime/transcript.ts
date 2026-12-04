/**
 * transcript.ts (apps/server/src/modules/realtime/transcript.ts)
 *
 * Manages partial/final transcripts, screen context injection, debounced AI triggers,
 * provider streaming + fallback, and DB persistence.
 */

import { realtimeManager } from "./manager.js";
import { REALTIME_EVENTS } from "./events.js";
import { streamConversationalReply } from "../ai/providers/index.js";
import { saveTranscript } from "../transcript/service.js";
import { incrementUsageStats } from "../usage/usage.service.js";
import { db } from "../../db/client.js";
import { env } from "../../config/env.js";
import type { ConversationTurn } from "../ai/types.js";

const partialBuffers = new Map<string, string>();
const speechFinalTimers = new Map<string, NodeJS.Timeout>();
const QUESTION_COMMIT_DEBOUNCE_MS = Math.max(
  80,
  Number(env.AI_RESPONSE_DEBOUNCE_MS) || 150,
);

export function emitPartialTranscript(
  sessionId: string,
  text: string,
  speakerName: string,
) {
  partialBuffers.set(`${sessionId}:${speakerName}`, text);
  const socket = realtimeManager.getSocket(sessionId);
  if (!socket) return;

  socket.send(
    JSON.stringify({
      event: REALTIME_EVENTS.transcript.partial,
      payload: {
        sessionId,
        text,
        speakerName,
        speakerType: "PARTICIPANT",
        isFinal: false,
        triggerAi: false,
      },
    }),
  );
}

export function emitTranscriptEvent(
  sessionId: string,
  payload: {
    sessionId: string;
    text: string;
    speakerName: string;
    speakerType: "USER" | "PARTICIPANT" | "AI";
    isFinal: boolean;
    triggerAi: boolean;
  },
) {
  const socket = realtimeManager.getSocket(sessionId);
  if (!socket) return;

  const event = payload.isFinal
    ? REALTIME_EVENTS.transcript.final
    : REALTIME_EVENTS.transcript.partial;

  socket.send(JSON.stringify({ event, payload }));
}

export function appendInterviewerSegment(sessionId: string, text: string) {
  realtimeManager.appendFinalSegment(sessionId, text);
}

export async function trackUserSpeech(sessionId: string, text: string) {
  realtimeManager.appendUserTurn(sessionId, text);
}

export function emitSpeechFinal(sessionId: string) {
  const existing = speechFinalTimers.get(sessionId);
  if (existing) clearTimeout(existing);

  const timer = setTimeout(async () => {
    speechFinalTimers.delete(sessionId);
    await triggerAiReply(sessionId);
  }, QUESTION_COMMIT_DEBOUNCE_MS);

  speechFinalTimers.set(sessionId, timer);
}

export async function triggerManualAiPrompt(
  sessionId: string,
  promptText: string,
) {
  const trimmed = promptText.trim();
  if (!trimmed) return;

  await saveTranscript(sessionId, "Prompt", "PARTICIPANT", trimmed);
  realtimeManager.appendFinalSegment(sessionId, trimmed);

  emitTranscriptEvent(sessionId, {
    sessionId,
    text: trimmed,
    speakerName: "Prompt",
    speakerType: "PARTICIPANT",
    isFinal: true,
    triggerAi: true,
  });

  await triggerAiReply(sessionId);
}

async function triggerAiReply(sessionId: string) {
  if (realtimeManager.isAiStreaming(sessionId)) {
    console.log(
      "[Transcript] AI already streaming for",
      sessionId,
      "— skipping.",
    );
    return;
  }

  const question = realtimeManager.commitUserTurn(sessionId);
  if (!question.trim()) {
    return;
  }

  const turns = realtimeManager.getTurns(sessionId);
  const socket = realtimeManager.getSocket(sessionId);
  if (!socket) return;

  const session = realtimeManager.getSession(sessionId);
  const mode = session?.mode === "meeting" ? "meeting" : "interview";
  const screenContext = realtimeManager.getScreenContext(sessionId);

  const turnsWithContext: ConversationTurn[] = screenContext.trim()
    ? [
        {
          role: "system",
          text: `Current screen context:\n${screenContext.trim()}`,
          timestamp: Date.now(),
        },
        ...turns,
      ]
    : turns;

  realtimeManager.setAiStreaming(sessionId, true);
  socket.send(
    JSON.stringify({
      event: REALTIME_EVENTS.ai.start,
      payload: { sessionId },
    }),
  );

  try {
    const providerMeta = await streamConversationalReply(
      sessionId,
      question,
      turnsWithContext,
      (token: string) => {
        realtimeManager.appendAiToken(sessionId, token);

        if (socket.readyState === 1) {
          socket.send(
            JSON.stringify({
              event: REALTIME_EVENTS.ai.token,
              payload: { sessionId, token },
            }),
          );
        }
      },
      mode,
    );

    const fullAiReply = realtimeManager.finalizeAiTurn(sessionId);

    if (fullAiReply.trim()) {
      await db.aiMessage.create({
        data: {
          sessionId,
          provider: providerMeta.provider,
          model: providerMeta.model,
          text: fullAiReply,
        },
      });
      await saveTranscript(sessionId, "Ted (AI)", "AI", fullAiReply);

      if (session?.userId) {
        const approxTokens = Math.max(
          1,
          Math.ceil((question.length + fullAiReply.length) / 4),
        );
        void incrementUsageStats(session.userId, { tokens: approxTokens });
      }
    }

    if (socket.readyState === 1) {
      socket.send(
        JSON.stringify({
          event: REALTIME_EVENTS.ai.end,
          payload: { sessionId },
        }),
      );
    }
  } catch (err) {
    console.error("[Transcript] AI stream error:", err);
    realtimeManager.finalizeAiTurn(sessionId);

    if (socket.readyState === 1) {
      socket.send(
        JSON.stringify({
          event: REALTIME_EVENTS.ai.error,
          payload: {
            sessionId,
            message:
              err instanceof Error && err.message
                ? err.message
                : "AI response failed. Please check your AI API keys.",
          },
        }),
      );
    }
  } finally {
    realtimeManager.setAiStreaming(sessionId, false);
  }
}
