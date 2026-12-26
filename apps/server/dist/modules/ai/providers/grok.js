import { env } from "../../../config/env.js";
import { buildSystemPrompt } from "../prompts.js";
function buildGrokMessages(question, turns, systemPrompt) {
    const systemTurns = turns.filter((t) => t.role === "system");
    const chatTurns = turns
        .filter((t) => t.role !== "system")
        .slice(-env.AI_MAX_HISTORY_TURNS);
    return [
        {
            role: "system",
            content: [systemPrompt, ...systemTurns.map((t) => t.text)].join("\n\n"),
        },
        ...chatTurns.map((t) => ({ role: t.role, content: t.text })),
        { role: "user", content: question },
    ];
}
export async function streamGrokResponse(question, turns, onToken, options, signal) {
    if (!env.XAI_API_KEY) {
        throw new Error("XAI_API_KEY is not configured.");
    }
    const { systemPrompt, maxOutputTokens } = buildSystemPrompt(options);
    const messages = buildGrokMessages(question, turns, systemPrompt);
    const baseUrl = env.XAI_API_BASE_URL.replace(/\/$/, "");
    const response = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        signal,
        headers: {
            Authorization: `Bearer ${env.XAI_API_KEY}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            model: "grok-3-mini",
            stream: true,
            temperature: 0.6,
            max_tokens: maxOutputTokens,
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
        if (done)
            break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || !line.startsWith("data:"))
                continue;
            const dataStr = line.slice(5).trim();
            if (dataStr === "[DONE]")
                return;
            let parsed;
            try {
                parsed = JSON.parse(dataStr);
            }
            catch {
                continue; // Ignore malformed SSE lines
            }
            const token = parsed.choices?.[0]?.delta?.content;
            if (token)
                onToken(token);
        }
    }
}
export async function generateGrokJson(prompt) {
    if (!env.XAI_API_KEY) {
        throw new Error("XAI_API_KEY is not configured.");
    }
    const baseUrl = env.XAI_API_BASE_URL.replace(/\/$/, "");
    const response = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        signal: AbortSignal.timeout(env.AI_FIRST_TOKEN_TIMEOUT_MS),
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
                    content: "Return ONLY valid JSON without markdown code fences or commentary.",
                },
                { role: "user", content: prompt },
            ],
        }),
    });
    if (!response.ok) {
        const errText = await response.text().catch(() => response.statusText);
        throw new Error(`xAI Grok JSON failed (${response.status}): ${errText}`);
    }
    const data = (await response.json());
    const content = data.choices?.[0]?.message?.content?.trim();
    if (!content) {
        throw new Error("Empty response from xAI Grok.");
    }
    return content;
}
