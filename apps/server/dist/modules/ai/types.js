/** How an answer is laid out: bullet triggers, a labelled outline, or a script. */
export const ANSWER_STYLES = ["cue", "structure", "full"];
export function isAnswerStyle(value) {
    return ANSWER_STYLES.includes(value);
}
