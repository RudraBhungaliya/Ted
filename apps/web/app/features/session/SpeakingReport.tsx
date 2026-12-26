import {
  FAST_PACE,
  formatDuration,
  LONG_ANSWER_SECONDS,
  SLOW_PACE,
} from "../interview/speaking";

export type SpeakingData = {
  speakingSeconds?: number | null;
  wordsPerMinute?: number | null;
  longestAnswerSeconds?: number | null;
  fillerCount?: number;
};

export type PreviousSpeaking = {
  sessions: number;
  wordsPerMinute: number;
  fillersPerMinute: number;
};

const FEW_FILLERS_PER_MINUTE = 2;
const MANY_FILLERS_PER_MINUTE = 5;

/** How the user spoke in a session, compared with their earlier ones. */
export default function SpeakingReport({
  data,
  previous,
}: {
  data?: SpeakingData;
  previous?: PreviousSpeaking | null;
}) {
  if (!data?.speakingSeconds) return null;

  const pace = data.wordsPerMinute ?? 0;
  const longest = data.longestAnswerSeconds ?? 0;
  const fillers = data.fillerCount ?? 0;
  const fillerRate = fillers / (data.speakingSeconds / 60);

  const rows = [
    {
      label: "Pace",
      value: `${pace} words/min`,
      note:
        pace > FAST_PACE
          ? "Fast. Pause after each point."
          : pace < SLOW_PACE
            ? "Slow. Shorter pauses keep attention."
            : "Easy to follow.",
      before: previous && `${previous.wordsPerMinute} before`,
    },
    {
      label: "Filler words",
      value: `${fillerRate.toFixed(1)} per min`,
      note:
        fillerRate >= MANY_FILLERS_PER_MINUTE
          ? "Often. Try a silent pause instead."
          : fillerRate > FEW_FILLERS_PER_MINUTE
            ? "Some, which is normal."
            : "Hardly any.",
      before: previous && `${previous.fillersPerMinute.toFixed(1)} before`,
    },
    {
      label: "Longest answer",
      value: formatDuration(longest),
      note:
        longest >= LONG_ANSWER_SECONDS
          ? "Long. Aim for under 2 minutes."
          : "Under 2 minutes.",
      before: null,
    },
    {
      label: "Speaking time",
      value: formatDuration(data.speakingSeconds),
      note: `${fillers} filler word${fillers === 1 ? "" : "s"} in total.`,
      before: null,
    },
  ];

  return (
    <section className="bg-white rounded-3xl p-6 sm:p-8 border border-stone-200/90 shadow-xs mb-8">
      <h2 className="text-base font-bold text-stone-900 tracking-tight">
        How You Spoke
      </h2>
      <p className="text-xs text-stone-500 mt-0.5 mb-4">
        {previous
          ? `Measured from your microphone. "Before" is ${
              previous.sessions === 1
                ? "your previous session"
                : `the average of your previous ${previous.sessions} sessions`
            }.`
          : "Measured from your microphone. Later sessions are compared with this one."}
      </p>
      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-5">
        {rows.map(({ label, value, note, before }) => (
          <div key={label}>
            <dt className="text-xs text-stone-500">{label}</dt>
            <dd className="mt-0.5">
              <span className="text-lg font-semibold text-stone-900 tabular-nums">
                {value}
              </span>
              {before && (
                <span className="block text-xs text-stone-500 tabular-nums">
                  {before}
                </span>
              )}
              <span className="block text-xs text-stone-600 mt-1">{note}</span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
