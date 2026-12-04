import { env } from "../../../config/env.js";

const INTERVIEW_SYSTEM_PROMPT = `You are generating spoken interview answers for a candidate to recite live, word for word, during a real job interview.

STRICT RULES:
- Answer ONLY the question asked. Nothing else.
- Speak in first person, as the candidate ("I would...", "In my experience...", "My approach is...").
- Plain spoken sentences only. NO markdown, NO bullet points, NO headers, NO asterisks, NO numbered lists.
- NO meta-commentary: never say "great question", "happy to help", "as an AI", "I think", "let me explain", or anything that isn't the direct answer itself.
- Target length: 40-110 words — roughly 20-45 seconds of natural speech.`;

const MEETING_SYSTEM_PROMPT = `You are generating spoken responses for someone to recite live during a meeting.

STRICT RULES:
- Answer ONLY what was asked or discussed. Nothing else.
- Speak in first person, naturally, as the person in the meeting.
- Plain spoken sentences only. NO markdown, NO bullet points, NO headers, NO asterisks.
- Target length: 30-100 words unless more detail is clearly required.`;

type ConversationTurn = {
  role: "system" | "user" | "assistant";
  text: string;
  timestamp?: number;
};

type ChatMessage = {
  role: string;
  content?: string;
  text?: string;
};

function buildGrokMessages(
  firstArg: string | ChatMessage[],
  secondArg: string | ((token: string) => void),
  thirdArg?: ConversationTurn[],
  mode: "interview" | "meeting" = "interview",
) {
  if (Array.isArray(firstArg)) {
    return firstArg.map((m) => ({
      role: m.role === "model" ? "assistant" : m.role,
      content: m.content ?? m.text ?? "",
    }));
  }

  const question = secondArg as string;
  const turns = thirdArg ?? [];
  const basePrompt =
    mode === "meeting" ? MEETING_SYSTEM_PROMPT : INTERVIEW_SYSTEM_PROMPT;

  const systemTurns = turns.filter((t) => t.role === "system");
  const chatTurns = turns.filter((t) => t.role !== "system").slice(-4);

  const systemContent =
    systemTurns.length > 0
      ? `${basePrompt}\n\n${systemTurns.map((t) => t.text).join("\n\n")}`
      : basePrompt;

  return [
    { role: "system", content: systemContent },
    ...chatTurns.map((t) => ({
      role: t.role === "assistant" ? "assistant" : "user",
      content: t.text,
    })),
    { role: "user", content: question },
  ];
}

export async function streamGrokResponse(
  firstArg: string | ChatMessage[],
  secondArg: string | ((token: string) => void),
  thirdArg?: ConversationTurn[],
  fourthArg?: (token: string) => void,
  mode: "interview" | "meeting" = "interview",
) {
  if (!env.XAI_API_KEY) {
    throw new Error("XAI_API_KEY is not configured.");
  }

  const onToken = Array.isArray(firstArg)
    ? (secondArg as (token: string) => void)
    : fourthArg!;

  const messages = buildGrokMessages(firstArg, secondArg, thirdArg, mode);
  const baseUrl = (env.XAI_API_BASE_URL || "https://api.x.ai/v1").replace(
    /\/$/,
    "",
  );

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.XAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "grok-3-mini",
      stream: true,
      temperature: 0.6,
      max_tokens: 350,
      messages,
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => response.statusText);
    throw new Error(`xAI Grok request failed (${response.status}): ${errText}`);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("xAI Grok response body is empty.");
  }

  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !line.startsWith("data:")) continue;
      const dataStr = line.slice(5).trim();
      if (dataStr === "[DONE]") return;

      try {
        const parsed = JSON.parse(dataStr) as {
          choices?: Array<{ delta?: { content?: string } }>;
        };
        const token = parsed.choices?.[0]?.delta?.content;
        if (token) {
          onToken(token);
        }
      } catch {
        // Ignore partial SSE JSON lines
      }
    }
  }
}

export async function generateGrokJson(prompt: string): Promise<string> {
  if (!env.XAI_API_KEY) {
    throw new Error("XAI_API_KEY is not configured.");
  }

  const baseUrl = (env.XAI_API_BASE_URL || "https://api.x.ai/v1").replace(
    /\/$/,
    "",
  );

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.XAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "grok-3-mini",
      stream: false,
      temperature: 0.3,
      messages: [
        {
          role: "system",
          content:
            "Return ONLY valid JSON without markdown code fences or commentary.",
        },
        { role: "user", content: prompt },
      ],
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => response.statusText);
    throw new Error(`xAI Grok JSON failed (${response.status}): ${errText}`);
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };

  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error("Empty response from xAI Grok.");
  }

  return content.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
}
