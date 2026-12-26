/**
 * Renders an answer: plain text, with ``` blocks shown as code. While an answer
 * is streaming, a block that is not closed yet already counts as code.
 */
export default function AnswerText({ text }: { text: string }) {
  return text.split("```").map((part, index) => {
    if (index % 2 === 0) {
      return part.trim() && <span key={index}>{part.trim()}</span>;
    }

    // The first line names the language
    const code = part.slice(part.indexOf("\n") + 1 || part.length).trimEnd();
    return (
      <pre
        key={index}
        className="my-2 overflow-x-auto rounded-lg bg-stone-900 p-2.5 font-mono text-[11px] leading-relaxed text-stone-50 whitespace-pre"
      >
        {code}
      </pre>
    );
  });
}
