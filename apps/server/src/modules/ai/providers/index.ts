import { streamGeminiResponse } from "./gemini.js";
import { streamGrokResponse } from "./grok.js";
import { streamWithTimeout } from "../stream.js";
import { env } from "../../../config/env.js";
import type { ConversationTurn, ReplyOptions, StreamTokenHandler } from "../types.js";

const PROVIDERS = [
  {
    provider: "gemini",
    model: "gemini-2.5-flash",
    isConfigured: () => Boolean(env.GEMINI_API_KEY),
    stream: streamGeminiResponse,
    seesImages: true,
  },
  {
    provider: "xai",
    model: "grok-3-mini",
    isConfigured: () => Boolean(env.XAI_API_KEY),
    stream: streamGrokResponse,
    seesImages: false,
  },
];

/**
 * Streams an answer from the first provider that works. Falls back to the next
 * one only while nothing has been shown to the user yet.
 */
export async function streamConversationalReply(
  question: string,
  turns: ConversationTurn[],
  onToken: StreamTokenHandler,
  options: ReplyOptions,
  sessionSignal: AbortSignal,
): Promise<{ provider: string; model: string }> {
  let lastError: unknown = new Error(
    "No AI provider API key configured (GEMINI_API_KEY or XAI_API_KEY).",
  );

  for (const { provider, model, isConfigured, stream, seesImages } of PROVIDERS) {
    if (!isConfigured()) continue;
    // Without the image or its text, a model would solve an invented problem.
    if (options.screen && !options.screen.ocrText && !seesImages) continue;

    let emittedAny = false;
    try {
      await streamWithTimeout(
        (emit, signal) => stream(question, turns, emit, options, signal),
        (token) => {
          emittedAny = true;
          onToken(token);
        },
        env.AI_FIRST_TOKEN_TIMEOUT_MS,
        sessionSignal,
      );
      if (!emittedAny) throw new Error(`${provider} returned an empty answer.`);
      return { provider, model };
    } catch (err) {
      if (sessionSignal.aborted || emittedAny) throw err;
      console.warn(
        `[AI Provider] ${provider} stream failed:`,
        err instanceof Error ? err.message : err,
      );
      lastError = err;
    }
  }

  throw lastError;
}
