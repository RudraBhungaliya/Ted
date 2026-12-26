/** Returns the first complete {...} block, ignoring braces inside strings. */
function extractFirstObject(text) {
    const start = text.indexOf("{");
    if (start === -1)
        return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
        const char = text[i];
        if (inString) {
            if (escaped)
                escaped = false;
            else if (char === "\\")
                escaped = true;
            else if (char === '"')
                inString = false;
            continue;
        }
        if (char === '"')
            inString = true;
        else if (char === "{")
            depth += 1;
        else if (char === "}") {
            depth -= 1;
            if (depth === 0)
                return text.slice(start, i + 1);
        }
    }
    return null; // Truncated response
}
/**
 * Parses an AI response that should contain one JSON object. Accepts bare JSON,
 * markdown-fenced JSON, and JSON surrounded by commentary.
 *
 * Returns null when the text is empty, truncated, malformed, or does not match
 * the schema, so the caller can move on to its next provider.
 */
export function parseAiJson(text, schema) {
    const candidate = extractFirstObject(text ?? "");
    if (!candidate)
        return null;
    try {
        const result = schema.safeParse(JSON.parse(candidate));
        return result.success ? result.data : null;
    }
    catch {
        return null;
    }
}
