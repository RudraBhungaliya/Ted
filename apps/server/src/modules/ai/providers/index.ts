import { streamGeminiResponse } from "./gemini.js";
import { streamGrokResponse } from "./grok.js";
import { env } from "../../../config/env.js";
import type { StreamTokenHandler, ConversationTurn } from "../types.js";

export async function streamAiProvider(
  messages: any[],
  onToken: StreamTokenHandler,
): Promise<{ provider: string; model: string }> {
  if (env.GEMINI_API_KEY) {
    try {
      await streamGeminiResponse(messages, onToken);
      return { provider: "gemini", model: "gemini-2.5-flash" };
    } catch (geminiErr) {
      console.warn(
        "[AI Provider] Gemini stream failed, attempting Grok fallback:",
        geminiErr instanceof Error ? geminiErr.message : geminiErr,
      );
      if (!env.XAI_API_KEY) throw geminiErr;
    }
  }

  if (env.XAI_API_KEY) {
    await streamGrokResponse(messages, onToken);
    return { provider: "xai", model: "grok-3-mini" };
  }

  throw new Error(
    "No AI provider API key configured (GEMINI_API_KEY or XAI_API_KEY).",
  );
}

export async function streamConversationalReply(
  sessionId: string,
  question: string,
  turns: ConversationTurn[],
  onToken: StreamTokenHandler,
  mode: "interview" | "meeting" = "interview",
): Promise<{ provider: string; model: string }> {
  let emittedAny = false;
  const wrappedOnToken = (token: string) => {
    emittedAny = true;
    onToken(token);
  };

  if (env.GEMINI_API_KEY) {
    try {
      await streamGeminiResponse(
        sessionId,
        question,
        turns,
        wrappedOnToken,
        mode,
      );
      return { provider: "gemini", model: "gemini-2.5-flash" };
    } catch (geminiErr) {
      console.warn(
        "[AI Provider] Gemini stream failed:",
        geminiErr instanceof Error ? geminiErr.message : geminiErr,
      );
      if (emittedAny || !env.XAI_API_KEY) {
        throw geminiErr;
      }
    }
  }

  if (env.XAI_API_KEY) {
    await streamGrokResponse(
      sessionId,
      question,
      turns,
      wrappedOnToken,
      mode,
    );
    return { provider: "xai", model: "grok-3-mini" };
  }

  throw new Error(
    "No AI provider API key configured (GEMINI_API_KEY or XAI_API_KEY).",
  );
}
