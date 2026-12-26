import type { AnswerStyle, ReplyOptions, SessionMode } from "./types.js";

// What stops the models from rambling, adding disclaimers, markdown and so on.
// The answer is read at a glance, or aloud, in the middle of a conversation.
const ROLE: Record<SessionMode, string> = {
  interview:
    "You help a candidate answer questions live during a real job interview.",
  meeting: "You help someone respond live during a meeting.",
};

const COMMON_RULES = `STRICT RULES:
- Answer ONLY the question asked. Nothing else.
- Write from the user's point of view, in the first person.
- Plain text only. NO markdown, NO asterisks, NO headers.
- NO meta-commentary: never say "great question", "happy to help", "as an AI", "let me explain", or anything that isn't the answer itself.
- NO disclaimers or caveats about your own knowledge or limitations.
- If the question is incomplete, ambiguous or cut off, answer the most likely intended question directly. Never ask for clarification.
- Start directly with the answer: no preamble, no "Sure,", no "Okay,".`;

const STYLES: Record<
  AnswerStyle,
  { format: string; maxOutputTokens: number }
> = {
  cue: {
    format: `FORMAT: talking points to glance at, not to read out.
- Exactly 3 lines, each starting with "• ".
- At most 8 words per line. Fragments, not sentences.
- Lead with the concrete keyword, name or number to mention.`,
    maxOutputTokens: 120,
  },
  structure: {
    format: `FORMAT: an outline of exactly 3 labelled parts, each on its own line:
Approach: how I tackle or tackled it
Proof: the concrete example, technology or number that backs it up
Result: the outcome or the trade-off
- One or two short sentences per part, at most 25 words.`,
    maxOutputTokens: 220,
  },
  full: {
    format: `FORMAT: a spoken answer to say word for word.
- Natural spoken sentences only. NO bullet points, NO lists, NO labels.
- 40-110 words, roughly 20-45 seconds of speech. Go longer only if the question explicitly asks for step-by-step detail.`,
    maxOutputTokens: 350,
  },
};

export function buildSystemPrompt({ mode, answerStyle }: ReplyOptions) {
  const { format, maxOutputTokens } = STYLES[answerStyle];

  return {
    systemPrompt: [
      ROLE[mode],
      COMMON_RULES,
      `${format}\n- Use this format even if earlier answers in the conversation look different.`,
    ].join("\n\n"),
    maxOutputTokens,
  };
}
