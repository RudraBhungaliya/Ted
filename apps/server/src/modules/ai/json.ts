import { GoogleGenAI, type Part } from "@google/genai";
import type { ZodType } from "zod";
import { env } from "../../config/env.js";
import { parseAiJson } from "../../utils/ai-json.js";
import { generateGrokJson } from "./providers/grok.js";

const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY || "not_configured" });

/**
 * Asks Gemini, then Grok, for a JSON object matching `schema`. A provider that
 * fails or answers with malformed JSON is skipped. Returns null when neither
 * gives a usable answer, so the caller can apply its own fallback.
 *
 * `image` is only sent to Gemini; Grok sees the prompt text alone.
 */
export async function generateAiJson<T>(options: {
  label: string;
  prompt: string;
  schema: ZodType<T>;
  image?: { mimeType: string; data: string };
  allowGrok?: boolean;
}): Promise<T | null> {
  const { label, prompt, schema, image, allowGrok = true } = options;

  const attempts: Array<[string, () => Promise<string | undefined>]> = [];

  if (env.GEMINI_API_KEY) {
    attempts.push([
      "Gemini",
      async () => {
        const parts: Part[] = [{ text: prompt }];
        if (image) parts.push({ inlineData: image });

        const response = await ai.models.generateContent({
          model: "gemini-2.5-flash",
          contents: [{ role: "user", parts }],
          config: {
            abortSignal: AbortSignal.timeout(env.AI_FIRST_TOKEN_TIMEOUT_MS),
            thinkingConfig: { thinkingBudget: 0 },
            responseMimeType: "application/json",
          },
        });
        return response.text;
      },
    ]);
  }

  if (env.XAI_API_KEY && allowGrok) {
    attempts.push(["Grok", () => generateGrokJson(prompt)]);
  }

  for (const [provider, request] of attempts) {
    try {
      const result = parseAiJson(await request(), schema);
      if (result) return result;
      console.warn(`[${label}] ${provider} returned malformed JSON.`);
    } catch (err) {
      console.warn(
        `[${label}] ${provider} request failed:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  return null;
}
