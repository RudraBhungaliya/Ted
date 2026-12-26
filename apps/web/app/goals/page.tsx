"use client";

import { useEffect, useRef, useState } from "react";
import { FileUp, Plus, Trash2 } from "lucide-react";
import Navbar from "../components/common/Navbar";
import GoalDocuments from "../features/goals/GoalDocuments";
import {
  goalsApi,
  setSelectedGoalId,
  type Goal,
  type GoalInput,
} from "../features/goals/api";
import { authApi } from "../lib/api/endpoints";

const EMPTY: GoalInput = {
  title: "",
  resume: "",
  jobDescription: "",
  stories: "",
};
const MAX_TEXT_LENGTH = 30_000;
const MAX_PDF_BYTES = 5 * 1024 * 1024;

const FIELDS = [
  {
    key: "resume",
    label: "Resume",
    placeholder: "Paste your resume, or upload a PDF.",
    rows: 10,
  },
  {
    key: "jobDescription",
    label: "Job description",
    placeholder: "Paste the job posting, or upload a PDF.",
    rows: 6,
  },
  {
    key: "stories",
    label: "Stories",
    placeholder:
      "Situations you want to draw on, with what you did and the measurable result.\n\nLeave an empty line between stories.",
    rows: 8,
  },
] as const;

type TextField = (typeof FIELDS)[number]["key"];

const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : "Something went wrong.";

export default function GoalsPage() {
  const [goals, setGoals] = useState<Goal[] | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<GoalInput>(EMPTY);
  const [isDirty, setIsDirty] = useState(false);
  const [busy, setBusy] = useState<"save" | "delete" | TextField | null>(null);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(
    null,
  );
  const fileInput = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<TextField>("resume");

  useEffect(() => {
    goalsApi
      .list()
      .then(({ data }) => {
        setGoals(data);
        if (data[0]) open(data[0]);
      })
      .catch(async (err) => {
        try {
          await authApi.me();
          setNotice({ error: true, text: messageOf(err) });
        } catch {
          window.location.href = "/login";
        }
      });
  }, []);

  function open(goal: Goal | null) {
    setEditingId(goal?.id ?? null);
    setDraft(
      goal
        ? {
            title: goal.title,
            resume: goal.resume,
            jobDescription: goal.jobDescription,
            stories: goal.stories,
          }
        : EMPTY,
    );
    setIsDirty(false);
    setNotice(null);
  }

  function switchTo(goal: Goal | null) {
    if (isDirty && !window.confirm("Discard your unsaved changes?")) return;
    open(goal);
  }

  function edit(changes: Partial<GoalInput>) {
    setDraft((current) => ({ ...current, ...changes }));
    setIsDirty(true);
    setNotice(null);
  }

  async function run(name: NonNullable<typeof busy>, task: () => Promise<void>) {
    setBusy(name);
    setNotice(null);
    try {
      await task();
    } catch (err) {
      setNotice({ error: true, text: messageOf(err) });
    } finally {
      setBusy(null);
    }
  }

  const save = () =>
    run("save", async () => {
      const { data } = editingId
        ? await goalsApi.update(editingId, draft)
        : await goalsApi.create(draft);
      setGoals((current) => [
        data,
        ...(current ?? []).filter((goal) => goal.id !== data.id),
      ]);
      open(data);
      setSelectedGoalId(data.id);
      setNotice({
        error: false,
        text: "Saved and selected for your next session.",
      });
    });

  const remove = () => {
    if (!editingId || !window.confirm(`Delete "${draft.title}"?`)) return;
    void run("delete", async () => {
      await goalsApi.remove(editingId);
      const rest = (goals ?? []).filter((goal) => goal.id !== editingId);
      setGoals(rest);
      open(rest[0] ?? null);
    });
  };

  const upload = (file: File) => {
    const field = uploadTarget.current;
    if (file.size > MAX_PDF_BYTES) {
      setNotice({ error: true, text: "The PDF is larger than 5 MB." });
      return;
    }
    if (
      draft[field].trim() &&
      !window.confirm("Replace the current text with the PDF's text?")
    ) {
      return;
    }
    void run(field, async () => {
      const { data } = await goalsApi.extractPdf(file);
      edit({ [field]: data.text });
      setNotice({
        error: false,
        text: "Text imported. Check it, then save.",
      });
    });
  };

  return (
    <main className="min-h-screen bg-[#FAF9F6] text-stone-900 font-sans pb-16">
      <Navbar />
      <div className="max-w-6xl mx-auto px-6 pt-10">
        <h1 className="text-3xl font-bold tracking-tight">Goals</h1>
        <p className="text-stone-500 text-sm mt-1 mb-8 max-w-2xl">
          Create one per job or meeting. Ted uses the parts that fit each
          question, so answers use your real projects, prices and numbers.
        </p>

        {!goals ? (
          !notice && <p className="text-sm text-stone-500">Loading goals...</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-[220px_1fr] gap-6 items-start">
            <nav aria-label="Your goals" className="space-y-1">
              {goals.map((goal) => (
                <button
                  key={goal.id}
                  type="button"
                  aria-current={goal.id === editingId}
                  onClick={() => switchTo(goal)}
                  className={`w-full text-left text-sm px-3 py-2 rounded-xl truncate cursor-pointer ${
                    goal.id === editingId
                      ? "bg-stone-900 text-white"
                      : "text-stone-700 hover:bg-stone-100"
                  }`}
                >
                  {goal.title}
                </button>
              ))}
              <button
                type="button"
                onClick={() => switchTo(null)}
                className="w-full flex items-center gap-2 text-sm px-3 py-2 rounded-xl text-stone-600 hover:bg-stone-100 cursor-pointer"
              >
                <Plus className="w-4 h-4" /> New goal
              </button>
            </nav>

            <div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
              className="bg-white border border-stone-200 rounded-2xl p-6 space-y-5"
            >
              <div>
                <label htmlFor="title" className="block text-sm font-semibold mb-1.5">
                  Title
                </label>
                <input
                  id="title"
                  required
                  maxLength={120}
                  value={draft.title}
                  onChange={(e) => edit({ title: e.target.value })}
                  placeholder="Backend engineer at Acme"
                  className="w-full rounded-xl border border-stone-200 px-3 py-2 text-sm focus:outline-none focus:border-stone-800"
                />
              </div>

              {FIELDS.map(({ key, label, placeholder, rows }) => (
                <div key={key}>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor={key} className="text-sm font-semibold">
                      {label}
                    </label>
                    {key !== "stories" && (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => {
                          uploadTarget.current = key;
                          fileInput.current?.click();
                        }}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-600 hover:text-stone-900 disabled:opacity-50 cursor-pointer"
                      >
                        <FileUp className="w-3.5 h-3.5" />
                        {busy === key ? "Reading..." : "Upload PDF"}
                      </button>
                    )}
                  </div>
                  <textarea
                    id={key}
                    rows={rows}
                    maxLength={MAX_TEXT_LENGTH}
                    value={draft[key]}
                    onChange={(e) => edit({ [key]: e.target.value })}
                    placeholder={placeholder}
                    className="w-full rounded-xl border border-stone-200 px-3 py-2 text-sm leading-relaxed focus:outline-none focus:border-stone-800"
                  />
                </div>
              ))}

              <input
                ref={fileInput}
                type="file"
                accept="application/pdf,.pdf"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = ""; // Allow picking the same file again
                  if (file) upload(file);
                }}
              />

              {notice && (
                <p
                  role={notice.error ? "alert" : "status"}
                  className={`text-sm ${notice.error ? "text-rose-700" : "text-emerald-700"}`}
                >
                  {notice.text}
                </p>
              )}

              <div className="flex items-center justify-between">
                <button
                  type="submit"
                  disabled={busy !== null || !draft.title.trim()}
                  className="px-5 py-2.5 rounded-xl bg-stone-900 text-white text-sm font-medium hover:bg-stone-800 disabled:opacity-50 cursor-pointer"
                >
                  {busy === "save" ? "Saving..." : "Save goal"}
                </button>
                {editingId && (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={remove}
                    className="inline-flex items-center gap-1.5 text-sm text-stone-500 hover:text-rose-700 disabled:opacity-50 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" /> Delete
                  </button>
                )}
              </div>
              <p className="text-xs text-stone-500">
                Relevant parts are sent to the AI provider with each question.
                Uploaded PDFs are read for their text and not stored. Changes
                apply to sessions you start afterwards.
              </p>
            </form>
            {editingId ? (
              <GoalDocuments key={editingId} goalId={editingId} />
            ) : (
              <p className="mt-4 px-1 text-sm text-stone-500">
                Save the goal to add documents, such as product docs or a
                pricing sheet.
              </p>
            )}
            </div>
          </div>
        )}
        {!goals && notice && (
          <p role="alert" className="text-sm text-rose-700">
            {notice.text}
          </p>
        )}
      </div>
    </main>
  );
}
