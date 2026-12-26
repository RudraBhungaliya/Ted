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
import { classifyQuestion } from "../ai/question-type.js";
import { forgetQuestions, isDuplicateQuestion } from "../ai/detector.js";
import { buildGoalContext } from "../goals/context.js";
import { buildKnowledgeContext } from "../goals/knowledge.js";
import type {
  ConversationTurn,
  ReplyOptions,
  ScreenInput,
} from "../ai/types.js";
import type { SessionState } from "./types.js";
import { clearCoaching, type CoachingUpdate } from "./coaching.js";

const speechFinalTimers = new Map<string, NodeJS.Timeout>();
const activeReplies = new Map<string, AbortController>();
const QUESTION_COMMIT_DEBOUNCE_MS = Math.max(
  80,
  Number(env.AI_RESPONSE_DEBOUNCE_MS) || 150,
);

function sendToClient(sessionId: string, event: string, payload: unknown) {
  // Looked up on every send because a reconnect replaces the socket, even in
  // the middle of an answer.
  const socket = realtimeManager.getSocket(sessionId);
  if (socket?.readyState === 1) {
    socket.send(JSON.stringify({ event, payload }));
  }
}

/** Cancels the pending trigger and any running AI request of a session. */
export function clearTranscriptState(sessionId: string) {
  clearTimeout(speechFinalTimers.get(sessionId));
  speechFinalTimers.delete(sessionId);
  activeReplies.get(sessionId)?.abort(new Error("Session ended"));
  activeReplies.delete(sessionId);
  forgetQuestions(sessionId);
  clearCoaching(sessionId);
}

export function emitCoaching(sessionId: string, update: CoachingUpdate) {
  sendToClient(sessionId, REALTIME_EVENTS.coaching.update, {
    sessionId,
    coaching: update,
  });
}

export function emitPartialTranscript(
  sessionId: string,
  text: string,
  speakerName: string,
) {
  sendToClient(sessionId, REALTIME_EVENTS.transcript.partial, {
    sessionId,
    text,
    speakerName,
    speakerType: "PARTICIPANT",
    isFinal: false,
    triggerAi: false,
  });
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
  const event = payload.isFinal
    ? REALTIME_EVENTS.transcript.final
    : REALTIME_EVENTS.transcript.partial;

  sendToClient(sessionId, event, payload);
}

export function appendInterviewerSegment(sessionId: string, text: string) {
  realtimeManager.appendFinalSegment(sessionId, text);
}

export function trackUserSpeech(sessionId: string, text: string) {
  realtimeManager.appendUserTurn(sessionId, text);
}

export function emitSpeechFinal(sessionId: string) {
  clearTimeout(speechFinalTimers.get(sessionId));

  speechFinalTimers.set(
    sessionId,
    setTimeout(() => {
      speechFinalTimers.delete(sessionId);
      triggerAiReply(sessionId).catch((err) => {
        console.error("[Transcript] AI reply failed:", err);
      });
    }, QUESTION_COMMIT_DEBOUNCE_MS),
  );
}

/** Answers a question that was asked while no reply could be started. */
export function resumePendingQuestion(sessionId: string) {
  if (realtimeManager.hasPendingQuestion(sessionId)) {
    emitSpeechFinal(sessionId);
  }
}

export async function triggerManualAiPrompt(
  sessionId: string,
  promptText: string,
) {
  const trimmed = promptText.trim();
  if (!trimmed) return;

  await saveTranscript(sessionId, "Prompt", "PARTICIPANT", trimmed);
  realtimeManager.appendFinalSegment(sessionId, trimmed);
  // The user may deliberately ask the same thing twice.
  forgetQuestions(sessionId);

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
  const session = realtimeManager.getSession(sessionId);
  const socket = realtimeManager.getSocket(sessionId);

  // In both cases the question stays pending: it is picked up when the current
  // answer ends, or when the client reconnects.
  if (!session || session.aiStreaming || socket?.readyState !== 1) {
    return;
  }

  const question = realtimeManager.commitUserTurn(sessionId);
  if (!question) return;

  // One sentence can arrive twice: through system audio and, picked up by the
  // microphone, on the mic channel.
  if (isDuplicateQuestion(sessionId, question)) return;

  // The question is passed separately, so leave it out of the history.
  const history = [...session.turns];
  if (history[history.length - 1]?.text === question) history.pop();

  const previousQuestions = history
    .filter((turn) => turn.role === "user")
    .map((turn) => turn.text);
  const questionKind =
    session.mode === "interview"
      ? classifyQuestion(question, previousQuestions)
      : null;
  session.questionKind = questionKind;

  if (session.goal) {
    // The previous question helps with follow-ups like "Can you go deeper?"
    const goalContext = buildGoalContext(
      session.goal,
      question,
      previousQuestions.at(-1),
    );
    if (goalContext) {
      history.unshift({
        role: "system",
        text: goalContext,
        timestamp: Date.now(),
      });
    }
  }

  if (session.knowledge) {
    history.unshift({
      role: "system",
      text: buildKnowledgeContext(
        session.knowledge,
        question,
        previousQuestions.at(-1),
      ),
      timestamp: Date.now(),
    });
  }

  const screenContext = session.screenContext.trim();
  if (screenContext) {
    history.unshift({
      role: "system",
      text: `Current screen context:\n${screenContext}`,
      timestamp: Date.now(),
    } satisfies ConversationTurn);
  }

  await streamReply(session, question, history, {
    mode: session.mode,
    answerStyle: session.answerStyle,
    questionKind,
  });
}

const SOLVE_SCREEN_QUESTION = "Solve the coding problem on my screen.";

/** Whether answers for this session can currently reach its client. */
export function isSessionLive(sessionId: string): boolean {
  return (
    Boolean(realtimeManager.getSession(sessionId)) &&
    realtimeManager.getSocket(sessionId)?.readyState === 1
  );
}

/**
 * Streams the solution of the coding problem in a screenshot. Pressing the
 * hotkey is a deliberate request, so it replaces an answer that is running.
 */
export async function solveScreen(sessionId: string, screen: ScreenInput) {
  await saveTranscript(
    sessionId,
    "Screen",
    "PARTICIPANT",
    SOLVE_SCREEN_QUESTION,
  );

  const session = realtimeManager.getSession(sessionId);
  if (!session) return;

  activeReplies.get(sessionId)?.abort(new Error("Replaced by a screen capture"));
  realtimeManager.finalizeAiTurn(sessionId);

  // What the interviewer just said belongs to this problem ("in Java,
  // please"), so use it here instead of answering it separately.
  clearTimeout(speechFinalTimers.get(sessionId));
  speechFinalTimers.delete(sessionId);
  realtimeManager.commitUserTurn(sessionId);
  const history = [...session.turns];
  realtimeManager.appendUserTurn(sessionId, SOLVE_SCREEN_QUESTION);

  // Lets follow-ups like "Can you do it in place?" refer to the problem.
  if (screen.ocrText) {
    realtimeManager.setScreenContext(
      sessionId,
      `Coding problem:\n${screen.ocrText.slice(0, 4000)}`,
    );
  }

  const questionKind = { type: "coding", isFollowUp: false } as const;
  session.questionKind = questionKind;
  emitTranscriptEvent(sessionId, {
    sessionId,
    text: SOLVE_SCREEN_QUESTION,
    speakerName: "Screen",
    speakerType: "PARTICIPANT",
    isFinal: true,
    triggerAi: true,
  });

  await streamReply(
    session,
    screen.ocrText
      ? `${SOLVE_SCREEN_QUESTION}\n\nText on the screen (OCR, may contain errors):\n${screen.ocrText}`
      : SOLVE_SCREEN_QUESTION,
    history,
    {
      mode: session.mode,
      answerStyle: session.answerStyle,
      questionKind,
      screen,
    },
  );
}

async function streamReply(
  session: SessionState,
  question: string,
  history: ConversationTurn[],
  options: ReplyOptions,
) {
  const { sessionId } = session;
  const reply = new AbortController();
  activeReplies.set(sessionId, reply);
  realtimeManager.setAiStreaming(sessionId, true);
  sendToClient(sessionId, REALTIME_EVENTS.ai.start, {
    sessionId,
    questionKind: options.questionKind,
  });

  try {
    const { provider, model } = await streamConversationalReply(
      question,
      history,
      (token: string) => {
        realtimeManager.appendAiToken(sessionId, token);
        sendToClient(sessionId, REALTIME_EVENTS.ai.token, { sessionId, token });
      },
      options,
      reply.signal,
    );

    const fullAiReply = realtimeManager.finalizeAiTurn(sessionId);

    if (fullAiReply.trim()) {
      await db.aiMessage.create({
        data: { sessionId, provider, model, text: fullAiReply },
      });
      await saveTranscript(sessionId, "Ted (AI)", "AI", fullAiReply);

      if (session.userId) {
        const approxTokens = Math.max(
          1,
          Math.ceil((question.length + fullAiReply.length) / 4),
        );
        void incrementUsageStats(session.userId, { tokens: approxTokens });
      }
    }

    // While this was being saved, a screen capture may have started a new one.
    if (activeReplies.get(sessionId) === reply) {
      sendToClient(sessionId, REALTIME_EVENTS.ai.end, { sessionId });
    }
  } catch (err) {
    if (reply.signal.aborted) return; // The session ended or a new answer started

    console.error("[Transcript] AI stream error:", err);
    realtimeManager.finalizeAiTurn(sessionId);
    forgetQuestions(sessionId); // Let the same question be asked again
    sendToClient(sessionId, REALTIME_EVENTS.ai.error, {
      sessionId,
      message:
        err instanceof Error && err.message
          ? err.message
          : "AI response failed. Please check your AI API keys.",
    });
  } finally {
    if (activeReplies.get(sessionId) === reply) {
      activeReplies.delete(sessionId);
      realtimeManager.setAiStreaming(sessionId, false);
      resumePendingQuestion(sessionId);
    }
  }
}
