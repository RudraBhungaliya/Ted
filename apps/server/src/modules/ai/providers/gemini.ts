import { GoogleGenAI } from "@google/genai";
import { env } from "../../../config/env.js";
import type { ConversationTurn, StreamTokenHandler } from "../types.js";

const ai = new GoogleGenAI({
  apiKey: env.GEMINI_API_KEY || "dummy_gemini_key",
});

// ─────────────────────────────────────────────────────────────────────────
// SYSTEM PROMPT
// This is what stops Gemini from rambling, adding disclaimers, "great
// question!", markdown, etc. The output is read ALOUD by the candidate
// during a live interview, so it must be clean spoken-language only.
// ─────────────────────────────────────────────────────────────────────────
const INTERVIEW_SYSTEM_PROMPT = `You are generating spoken interview answers for a candidate to recite live, word for word, during a real job interview.

STRICT RULES:
- Answer ONLY the question asked. Nothing else.
- Speak in first person, as the candidate ("I would...", "In my experience...", "My approach is...").
- Plain spoken sentences only. NO markdown, NO bullet points, NO headers, NO asterisks, NO numbered lists.
- NO meta-commentary: never say "great question", "happy to help", "as an AI", "I think", "let me explain", or anything that isn't the direct answer itself.
- NO disclaimers, hedging, or caveats about your own knowledge or limitations.
- Target length: 40-110 words — roughly 20-45 seconds of natural speech. Only go longer if the question explicitly asks for deep step-by-step detail.
- If the question is incomplete, ambiguous, or cut off, answer the most likely intended question directly. Never ask for clarification.
- Never break character. You ARE the candidate's voice.

Begin every response as if you are mid-conversation, answering naturally — no preamble, no "Sure," no "Okay,".`;

const MEETING_SYSTEM_PROMPT = `You are generating spoken responses for someone to recite live during a meeting.

STRICT RULES:
- Answer ONLY what was asked or discussed. Nothing else.
- Speak in first person, naturally, as the person in the meeting.
- Plain spoken sentences only. NO markdown, NO bullet points, NO headers, NO asterisks.
- NO meta-commentary, NO disclaimers, NO "as an AI".
- Target length: 30-100 words unless more detail is clearly required.
- Never break character.`;

/**
 * Trims history to keep latency low. The current question carries far more
 * weight than old context, and a shorter prompt = faster time-to-first-token.
 */
export async function streamGeminiResponse(
  question: string,
  turns: ConversationTurn[],
  onToken: StreamTokenHandler,
  mode: "interview" | "meeting",
  abortSignal: AbortSignal,
) {
  const basePrompt =
    mode === "meeting" ? MEETING_SYSTEM_PROMPT : INTERVIEW_SYSTEM_PROMPT;

  // System turns (e.g. screen context) are folded into the system instruction:
  // Gemini's `contents` array only accepts "user" | "model" roles.
  const systemTurns = turns.filter((t) => t.role === "system");
  const chatTurns = turns
    .filter((t) => t.role !== "system")
    .slice(-env.AI_MAX_HISTORY_TURNS);

  const stream = await ai.models.generateContentStream({
    model: "gemini-2.5-flash",
    contents: [
      ...chatTurns.map((turn) => ({
        role: turn.role === "assistant" ? "model" : "user",
        parts: [{ text: turn.text }],
      })),
      { role: "user", parts: [{ text: question }] },
    ],
    config: {
      abortSignal,
      systemInstruction: [basePrompt, ...systemTurns.map((t) => t.text)].join(
        "\n\n",
      ),
      // CRITICAL for latency: gemini-2.5-flash defaults to "thinking" mode,
      // which adds significant delay before the first token streams out.
      // For interview answers we want speed over deep reasoning.
      thinkingConfig: {
        thinkingBudget: 0,
      },
      // Keep responses tight — backs up the prompt's length instruction
      // and prevents runaway generations from adding extra latency.
      maxOutputTokens: 300,
      temperature: 0.6,
    },
  });

  for await (const chunk of stream) {
    if (chunk.text) onToken(chunk.text);
  }
}
