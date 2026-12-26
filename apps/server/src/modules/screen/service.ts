import { z } from "zod";
import { generateAiJson } from "../ai/json.js";
import { realtimeManager } from "../realtime/manager.js";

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

const screenAnalysisSchema = z.object({
  headline: z.string().default(""),
  analysis: z.string().trim().min(1),
  suggestedAction: z.string().default(""),
});

export function parseDataUrl(image: string) {
  const match = image.match(/^data:([^;,]+);base64,(.+)$/);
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

  let result: ScreenAnalysisResult | null = await generateAiJson({
    label: "Screen",
    prompt: promptText,
    schema: screenAnalysisSchema,
    image: input.image ? parseDataUrl(input.image) : undefined,
    // Grok cannot see the image, so it needs some text to work with.
    allowGrok: Boolean(cleanOcr || input.transcript.trim()),
  });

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
    result.headline.trim() ? `Headline: ${result.headline.trim()}` : "",
    result.analysis.trim() ? `Analysis: ${result.analysis.trim()}` : "",
    result.suggestedAction.trim()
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
