/**
 * Live feedback on how the user speaks: length, pace and filler words of the
 * current answer. Based on the microphone channel only.
 */
// A longer silence means that a new answer has started.
const MAX_PAUSE_MS = 15_000;
const MIN_SPEECH_FOR_PACE_MS = 5_000;
// "Okay" or "Right, I see" from the interviewer does not end an answer.
const MIN_INTERVIEWER_WORDS = 4;
const HESITATION = /(^|\s)(?:u+m+|u+h+m*)(?:[,.…]+(?=\s|$)|(?=\s|$))/gi;
// These are only fillers in some places. Deepgram puts a comma behind them
// there, as in "and like, we moved it", but not in "tools like Redis".
const SOFT_FILLER = /(?:^|[,.?!] |\b(?:and|but|so|because) )(?:like|you know|i mean),/gi;
const answers = new Map();
const totals = new Map();
const interviewerSpoke = new Set();
function countWords(text) {
    return text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}
export function countFillers(text) {
    return ((text.match(HESITATION)?.length ?? 0) +
        (text.match(SOFT_FILLER)?.length ?? 0));
}
/** Removes "um" and "uh", which only the filler counter needs. */
export function removeHesitations(text) {
    const cleaned = text.replace(HESITATION, "").trim();
    if (cleaned === text.trim())
        return cleaned;
    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}
export function trackInterviewerSpeech(sessionId, text) {
    if (countWords(text) >= MIN_INTERVIEWER_WORDS)
        interviewerSpoke.add(sessionId);
}
export function trackAnswer(sessionId, { text, isFinal, spokenSeconds }, now = Date.now()) {
    const spokenMs = Math.max(0, spokenSeconds * 1000);
    const startedAt = now - spokenMs;
    let answer = answers.get(sessionId);
    if (!answer ||
        interviewerSpoke.has(sessionId) ||
        startedAt - answer.lastSpokenAt > MAX_PAUSE_MS) {
        answer = { startedAt, lastSpokenAt: now, speechMs: 0, words: 0, fillers: 0 };
        answers.set(sessionId, answer);
        interviewerSpoke.delete(sessionId);
    }
    answer.lastSpokenAt = now;
    // Interim results are repeated in the final one, so only count that.
    if (isFinal) {
        const total = totals.get(sessionId) ?? {
            speechMs: 0,
            words: 0,
            fillers: 0,
            longestAnswerMs: 0,
        };
        totals.set(sessionId, total);
        const words = countWords(removeHesitations(text));
        const fillers = countFillers(text);
        for (const counter of [answer, total]) {
            counter.speechMs += spokenMs;
            counter.words += words;
            counter.fillers += fillers;
        }
        total.longestAnswerMs = Math.max(total.longestAnswerMs, now - answer.startedAt);
    }
    return {
        elapsedMs: now - answer.startedAt,
        wordsPerMinute: answer.speechMs >= MIN_SPEECH_FOR_PACE_MS
            ? Math.round(answer.words / (answer.speechMs / 60_000))
            : null,
        fillers: answer.fillers,
    };
}
/** Null when there was too little speech to say anything about it. */
export function getSpeakingTotals(sessionId) {
    const total = totals.get(sessionId);
    if (!total || total.speechMs < MIN_SPEECH_FOR_PACE_MS)
        return null;
    return {
        speakingSeconds: Math.round(total.speechMs / 1000),
        wordsPerMinute: Math.round(total.words / (total.speechMs / 60_000)),
        longestAnswerSeconds: Math.round(total.longestAnswerMs / 1000),
        fillerCount: total.fillers,
    };
}
export function clearCoaching(sessionId) {
    totals.delete(sessionId);
    answers.delete(sessionId);
    interviewerSpoke.delete(sessionId);
}
