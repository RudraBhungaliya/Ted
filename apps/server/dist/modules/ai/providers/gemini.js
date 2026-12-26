import { GoogleGenAI } from "@google/genai";
import { env } from "../../../config/env.js";
import { buildSystemPrompt } from "../prompts.js";
const ai = new GoogleGenAI({
    apiKey: env.GEMINI_API_KEY || "dummy_gemini_key",
});
/**
 * Trims history to keep latency low. The current question carries far more
 * weight than old context, and a shorter prompt = faster time-to-first-token.
 */
export async function streamGeminiResponse(question, turns, onToken, options, abortSignal) {
    const { systemPrompt, maxOutputTokens, thinkingBudget } = buildSystemPrompt(options);
    const image = options.screen?.image;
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
            {
                role: "user",
                parts: [
                    { text: question },
                    ...(image ? [{ inlineData: image }] : []),
                ],
            },
        ],
        config: {
            abortSignal,
            systemInstruction: [systemPrompt, ...systemTurns.map((t) => t.text)].join("\n\n"),
            // CRITICAL for latency: gemini-2.5-flash defaults to "thinking" mode,
            // which adds significant delay before the first token streams out.
            // For interview answers we want speed over deep reasoning.
            thinkingConfig: {
                thinkingBudget,
            },
            // Keep responses tight — backs up the prompt's length instruction
            // and prevents runaway generations from adding extra latency.
            // Gemini counts thinking as output.
            maxOutputTokens: maxOutputTokens + thinkingBudget,
            temperature: 0.6,
        },
    });
    for await (const chunk of stream) {
        if (chunk.text)
            onToken(chunk.text);
    }
}
