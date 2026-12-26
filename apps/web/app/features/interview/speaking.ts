/** What counts as comfortable to listen to, live and in the session report. */
export const SLOW_PACE = 110;
export const FAST_PACE = 170;
export const LONG_ANSWER_SECONDS = 120;

export function formatDuration(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
