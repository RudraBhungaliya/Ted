"use client";

import { useEffect, useState } from "react";
import { useInterviewStore } from "./store";

// Results arrive about once a second while someone speaks.
const STILL_SPEAKING_MS = 2500;
const LONG_ANSWER_SECONDS = 120;
const SLOW_PACE = 110;
const FAST_PACE = 170;
const MANY_FILLERS = 5;

function Metric({
  value,
  title,
  warn,
}: {
  value: string;
  title: string;
  warn: boolean;
}) {
  return (
    <span
      title={title}
      className={warn ? "font-semibold text-amber-700" : undefined}
    >
      {value}
    </span>
  );
}

/** Length, pace and filler words of the answer the user is giving. */
export default function CoachingBar() {
  const coaching = useInterviewStore((state) => state.coaching);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!coaching) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [coaching]);

  let seconds = 0;
  if (coaching) {
    const isSpeaking = now - coaching.lastSpokenAt < STILL_SPEAKING_MS;
    const end = isSpeaking ? now : coaching.lastSpokenAt;
    seconds = Math.max(0, Math.floor((end - coaching.startedAt) / 1000));
  }
  const pace = coaching?.wordsPerMinute ?? null;
  const fillers = coaching?.fillers ?? 0;

  return (
    <div className="mt-2 flex flex-none items-center justify-center gap-3 text-[10px] tabular-nums text-stone-500">
      <Metric
        value={`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`}
        title="Length of your current answer. Aim for under 2 minutes."
        warn={seconds >= LONG_ANSWER_SECONDS}
      />
      <Metric
        value={
          pace === null
            ? "– wpm"
            : `${pace} wpm${pace > FAST_PACE ? " · slow down" : pace < SLOW_PACE ? " · speed up" : ""}`
        }
        title={`Your speaking pace. ${SLOW_PACE} to ${FAST_PACE} words per minute is comfortable to follow.`}
        warn={pace !== null && (pace > FAST_PACE || pace < SLOW_PACE)}
      />
      <Metric
        value={`${fillers} filler${fillers === 1 ? "" : "s"}`}
        title={'"Um", "uh", "like", "you know" and "I mean" in your current answer'}
        warn={fillers >= MANY_FILLERS}
      />
    </div>
  );
}
