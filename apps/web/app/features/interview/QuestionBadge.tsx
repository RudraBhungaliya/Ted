"use client";

import { useInterviewStore } from "./store";

const LABELS = {
  behavioral: "Behavioral",
  coding: "Coding",
  system_design: "System design",
  general: "",
};

/** Shows what kind of question Ted is answering, if it is a known kind. */
export default function QuestionBadge() {
  const kind = useInterviewStore((state) => state.questionKind);
  if (!kind) return null;

  const label = [LABELS[kind.type], kind.isFollowUp && "Follow-up"]
    .filter(Boolean)
    .join(" · ");
  if (!label) return null;

  return (
    <span className="rounded-md bg-stone-200/80 px-1.5 py-0.5 text-[9px] font-semibold normal-case tracking-normal text-stone-700 whitespace-nowrap">
      {label}
    </span>
  );
}
