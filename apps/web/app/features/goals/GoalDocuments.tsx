"use client";

import { useEffect, useRef, useState } from "react";
import { FileText, FileUp, Trash2 } from "lucide-react";
import { goalsApi, type GoalDocument } from "./api";

const MAX_DOCUMENT_LENGTH = 100_000;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : "Something went wrong.";

async function readFile(file: File): Promise<string> {
  if (file.size > MAX_FILE_BYTES) throw new Error("The file is larger than 5 MB.");
  if (/\.pdf$/i.test(file.name)) {
    return (await goalsApi.extractPdf(file, "document")).data.text;
  }
  if (/\.(?:txt|md|markdown|csv)$/i.test(file.name)) return file.text();
  throw new Error("Use a PDF, text, Markdown or CSV file.");
}

/** The documents of a saved goal. Changes apply at once, without "Save". */
export default function GoalDocuments({ goalId }: { goalId: string }) {
  const [documents, setDocuments] = useState<GoalDocument[] | null>(null);
  const [busy, setBusy] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [isPasting, setIsPasting] = useState(false);
  const [pasted, setPasted] = useState({ title: "", text: "" });
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    goalsApi.listDocuments(goalId).then(
      ({ data }) => !cancelled && setDocuments(data),
      (err) => !cancelled && setErrors([messageOf(err)]),
    );
    return () => {
      cancelled = true;
    };
  }, [goalId]);

  async function add(title: string, text: string) {
    const { data } = await goalsApi.addDocument(goalId, { title, text });
    setDocuments((current) => [...(current ?? []), data]);
  }

  async function upload(files: File[]) {
    const failed: string[] = [];
    setErrors([]);
    for (const file of files) {
      setBusy(`Reading ${file.name}...`);
      try {
        await add(file.name.slice(0, 120), await readFile(file));
      } catch (err) {
        failed.push(`${file.name}: ${messageOf(err)}`);
      }
    }
    setErrors(failed);
    setBusy("");
  }

  async function savePasted() {
    setErrors([]);
    setBusy("Adding...");
    try {
      await add(pasted.title, pasted.text);
      setPasted({ title: "", text: "" });
      setIsPasting(false);
    } catch (err) {
      setErrors([messageOf(err)]);
    } finally {
      setBusy("");
    }
  }

  async function remove(document: GoalDocument) {
    if (!window.confirm(`Remove "${document.title}"?`)) return;
    setErrors([]);
    try {
      await goalsApi.removeDocument(goalId, document.id);
      setDocuments((current) =>
        (current ?? []).filter(({ id }) => id !== document.id),
      );
    } catch (err) {
      setErrors([messageOf(err)]);
    }
  }

  return (
    <section
      aria-labelledby="documents-heading"
      className="mt-6 bg-white border border-stone-200 rounded-2xl p-6"
    >
      <h2 id="documents-heading" className="text-sm font-semibold">
        Documents
      </h2>
      <p className="text-xs text-stone-500 mt-1 mb-4">
        Product docs, pricing sheets or wiki pages. Ted looks up facts here
        during the conversation, and offers to follow up when they hold no
        answer.
      </p>

      {documents && documents.length > 0 && (
        <ul className="mb-4 divide-y divide-stone-100 border-y border-stone-100">
          {documents.map((document) => (
            <li key={document.id} className="flex items-center gap-3 py-2">
              <FileText className="w-4 h-4 flex-none text-stone-400" />
              <span className="min-w-0 flex-1 truncate text-sm">
                {document.title}
              </span>
              <span className="text-xs text-stone-500 tabular-nums whitespace-nowrap">
                {document.length.toLocaleString("en-US")} characters
              </span>
              <button
                type="button"
                onClick={() => void remove(document)}
                aria-label={`Remove ${document.title}`}
                className="p-1 text-stone-400 hover:text-rose-700 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {isPasting ? (
        <div className="space-y-3">
          <input
            aria-label="Document title"
            maxLength={120}
            value={pasted.title}
            onChange={(e) => setPasted({ ...pasted, title: e.target.value })}
            placeholder="Title, such as Pricing 2027"
            className="w-full rounded-xl border border-stone-200 px-3 py-2 text-sm focus:outline-none focus:border-stone-800"
          />
          <textarea
            aria-label="Document text"
            rows={8}
            maxLength={MAX_DOCUMENT_LENGTH}
            value={pasted.text}
            onChange={(e) => setPasted({ ...pasted, text: e.target.value })}
            placeholder="Paste the text of a page."
            className="w-full rounded-xl border border-stone-200 px-3 py-2 text-sm leading-relaxed focus:outline-none focus:border-stone-800"
          />
          <div className="flex gap-4 text-sm font-medium">
            <button
              type="button"
              disabled={Boolean(busy) || !pasted.title.trim() || !pasted.text.trim()}
              onClick={() => void savePasted()}
              className="text-stone-900 disabled:opacity-50 cursor-pointer"
            >
              Add document
            </button>
            <button
              type="button"
              onClick={() => setIsPasting(false)}
              className="text-stone-500 hover:text-stone-900 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-4 text-sm font-medium">
          <button
            type="button"
            disabled={Boolean(busy) || !documents}
            onClick={() => fileInput.current?.click()}
            className="inline-flex items-center gap-1.5 text-stone-700 hover:text-stone-900 disabled:opacity-50 cursor-pointer"
          >
            <FileUp className="w-4 h-4" /> Upload files
          </button>
          <button
            type="button"
            disabled={Boolean(busy) || !documents}
            onClick={() => setIsPasting(true)}
            className="text-stone-700 hover:text-stone-900 disabled:opacity-50 cursor-pointer"
          >
            Paste text
          </button>
          <span role="status" className="text-xs font-normal text-stone-500">
            {busy || "PDF, text, Markdown or CSV"}
          </span>
        </div>
      )}

      <input
        ref={fileInput}
        type="file"
        multiple
        accept=".pdf,.txt,.md,.markdown,.csv"
        className="hidden"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = ""; // Allow picking the same file again
          if (files.length > 0) void upload(files);
        }}
      />

      {errors.length > 0 && (
        <div role="alert" className="mt-3 space-y-1 text-sm text-rose-700">
          {errors.map((error) => (
            <p key={error}>{error}</p>
          ))}
        </div>
      )}
    </section>
  );
}
