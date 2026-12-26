"use client";

import { useInterviewStore, type AnswerStyle } from "./store";

const STYLES: Array<{ value: AnswerStyle; label: string; title: string }> = [
  { value: "cue", label: "Cue", title: "Three short talking points" },
  {
    value: "structure",
    label: "Structure",
    title: "Approach, proof and result",
  },
  { value: "full", label: "Full", title: "A complete spoken answer" },
];

/** Applies from the next answer on. */
export default function AnswerStyleToggle({
  onChange,
}: {
  onChange: (style: AnswerStyle) => void;
}) {
  const answerStyle = useInterviewStore((state) => state.answerStyle);

  return (
    <div
      role="group"
      aria-label="Answer style"
      className="flex rounded-lg border border-amber-200 bg-white/70 p-0.5"
    >
      {STYLES.map(({ value, label, title }) => (
        <button
          key={value}
          type="button"
          title={title}
          aria-pressed={answerStyle === value}
          onClick={() => onChange(value)}
          className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold cursor-pointer transition-colors ${
            answerStyle === value
              ? "bg-stone-900 text-white"
              : "text-stone-600 hover:text-stone-900"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
