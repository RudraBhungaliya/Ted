import type { StreamTokenHandler } from "./types.js";

type StreamRun = (
  onToken: StreamTokenHandler,
  signal: AbortSignal,
) => Promise<void>;

/**
 * Runs one provider stream and aborts the upstream request when no token
 * arrives within `timeoutMs`, either at the start or between two tokens, or
 * when `sessionSignal` aborts because the session ended.
 *
 * Settles as soon as the abort happens, even if the provider SDK is slow to
 * react, and drops any token that still arrives afterwards. That keeps a slow
 * provider from mixing its output into the fallback provider's answer.
 */
export async function streamWithTimeout(
  run: StreamRun,
  onToken: StreamTokenHandler,
  timeoutMs: number,
  sessionSignal: AbortSignal,
): Promise<void> {
  const timeout = new AbortController();
  const signal = AbortSignal.any([timeout.signal, sessionSignal]);
  signal.throwIfAborted();

  let timer: NodeJS.Timeout;
  const restartTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timeout.abort(new Error("AI response timed out. Please try again."));
    }, timeoutMs);
  };

  let onAbort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });

  restartTimer();
  try {
    await Promise.race([
      run((token) => {
        if (signal.aborted) return;
        restartTimer();
        onToken(token);
      }, signal),
      aborted,
    ]);
  } finally {
    clearTimeout(timer!);
    signal.removeEventListener("abort", onAbort);
  }
}
