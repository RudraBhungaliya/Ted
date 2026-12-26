import type { QuestionKind } from "./question-type.js";

export type ConversationRole =
    | "system"
    | "user"
    | "assistant";

export type ConversationTurn = {
    role : 
        ConversationRole;
    text : 
        string;
    timestamp : 
        number;
};

export type StreamTokenHandler = (token : string) => void;

export type SessionMode = "interview" | "meeting";

/** How an answer is laid out: bullet triggers, a labelled outline, or a script. */
export const ANSWER_STYLES = ["cue", "structure", "full"] as const;

export type AnswerStyle = (typeof ANSWER_STYLES)[number];

export function isAnswerStyle(value: unknown): value is AnswerStyle {
    return ANSWER_STYLES.includes(value as AnswerStyle);
}

/** A screenshot to solve. At least one of the two is set. */
export type ScreenInput = {
    image? : { mimeType : string; data : string };
    ocrText : string;
};

export type ReplyOptions = {
    mode : SessionMode;
    answerStyle : AnswerStyle;
    /** Null when the question was not classified, as in meetings. */
    questionKind : QuestionKind | null;
    /** Set when the answer is the solution to a problem on the screen. */
    screen? : ScreenInput;
};
