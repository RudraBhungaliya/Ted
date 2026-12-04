import { GoogleGenAI } from "@google/genai";
import { env } from "../../config/env.js";
import { realtimeManager } from "../realtime/manager.js";
import { generateGrokJson } from "../ai/providers/grok.js";

const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY || "dummy_gemini_key" });

type ScreenAnalysisInput = {
  sessionId: string;
  transcript: string;
  image?: string;
  ocrText?: string;
};

type ScreenAnalysisResult = {
  headline: string;
  analysis: string;
  suggestedAction: string;
  ocrText?: string;
};

function parseDataUrl(image: string) {
  const match = image.match(/^data:(.+);base64,(.+)$/);
  if (match) {
    return {
      mimeType: match[1],
      data: match[2],
    };
  }
  return {
    mimeType: "image/jpeg",
    data: image,
  };
}

export async function analyzeScreenFrame(
  input: ScreenAnalysisInput,
): Promise<ScreenAnalysisResult> {
  const cleanOcr = (input.ocrText ?? "").trim();
  const promptText = `You are Ted's screen assistant.

Analyze the visible screen content, OCR text, and recent conversation transcript together. Be concise, practical, and specific (identify coding problems, UI errors, docs, or meeting slides).

OCR Extracted Text:
${cleanOcr || "No OCR text extracted."}

Conversation Transcript:
${input.transcript.trim() || "No transcript yet."}

Return valid JSON with these exact keys:
{
  "headline": "short label for what is on screen",
  "analysis": "2-4 concise sentences describing what is shown and the core problem or context",
  "suggestedAction": "one concrete immediate step or key insight for the user"
}`;

  let result: ScreenAnalysisResult | null = null;

  if (env.GEMINI_API_KEY && (input.image || cleanOcr)) {
    try {
      const parts: any[] = [{ text: promptText }];
      if (input.image) {
        const { mimeType, data } = parseDataUrl(input.image);
        parts.push({ inlineData: { mimeType, data } });
      }
      const response = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: [
          {
            role: "user",
            parts,
          },
        ],
        config: {
          thinkingConfig: { thinkingBudget: 0 },
          responseMimeType: "application/json",
        },
      });

      if (response.text) {
        const cleaned = response.text
          .replace(/^```json\s*/i, "")
          .replace(/^```\s*/i, "")
          .replace(/```$/i, "")
          .trim();
        result = JSON.parse(cleaned) as ScreenAnalysisResult;
      }
    } catch (err) {
      console.warn(
        "[Screen] Gemini Vision analysis failed, trying fallback:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  if (!result && env.XAI_API_KEY && (cleanOcr || input.transcript.trim())) {
    try {
      const grokText = await generateGrokJson(promptText);
      result = JSON.parse(grokText) as ScreenAnalysisResult;
    } catch (err) {
      console.warn(
        "[Screen] Grok fallback analysis failed:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  if (!result) {
    result = {
      headline: cleanOcr ? "Screen Text Captured" : "Screen Frame Captured",
      analysis: cleanOcr
        ? cleanOcr.slice(0, 400)
        : "Screen image captured cleanly for live context.",
      suggestedAction:
        "Continue speaking or ask Ted a question about what is on your screen.",
    };
  }

  result.ocrText = cleanOcr || undefined;

  const screenContext = [
    result.headline?.trim() ? `Headline: ${result.headline.trim()}` : "",
    result.analysis?.trim() ? `Analysis: ${result.analysis.trim()}` : "",
    result.suggestedAction?.trim()
      ? `Suggested action: ${result.suggestedAction.trim()}`
      : "",
    cleanOcr ? `OCR Screen Text:\n${cleanOcr.slice(0, 1200)}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  if (screenContext.trim()) {
    realtimeManager.setScreenContext(input.sessionId, screenContext);
  }

  return result;
}
