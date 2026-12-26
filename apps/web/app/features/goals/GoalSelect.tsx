"use client";

import { useEffect, useId, useState } from "react";
import {
  getSelectedGoalId,
  goalsApi,
  setSelectedGoalId,
  type Goal,
} from "./api";

/** Picks the goal that grounds the answers of the next session. */
export default function GoalSelect({ className = "" }: { className?: string }) {
  const id = useId();
  const [goals, setGoals] = useState<Goal[] | null>(null);
  const [selected, setSelected] = useState("");

  useEffect(() => {
    let cancelled = false;
    goalsApi
      .list()
      .then(({ data }) => {
        if (cancelled) return;
        const stored = getSelectedGoalId();
        // Forget a deleted goal, or one from another account.
        const valid = data.some((goal) => goal.id === stored) ? stored : null;
        setSelectedGoalId(valid);
        setSelected(valid ?? "");
        setGoals(data);
      })
      .catch((err) => console.warn("Failed to load goals:", err));
    return () => {
      cancelled = true;
    };
  }, []);

  if (!goals) return null;

  if (goals.length === 0) {
    return (
      <p className={`text-[11px] text-stone-500 ${className}`}>
        Add your resume under Goals in the Ted workspace to get answers based on
        your own experience.
      </p>
    );
  }

  return (
    <div className={className}>
      <label
        htmlFor={id}
        className="block text-[11px] font-semibold text-stone-600 mb-1"
      >
        Answer from
      </label>
      <select
        id={id}
        value={selected}
        onChange={(e) => {
          setSelected(e.target.value);
          setSelectedGoalId(e.target.value || null);
        }}
        className="w-full rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs text-stone-900 focus:outline-none focus:border-stone-800"
      >
        <option value="">General knowledge (no goal)</option>
        {goals.map((goal) => (
          <option key={goal.id} value={goal.id}>
            {goal.title}
          </option>
        ))}
      </select>
    </div>
  );
}
