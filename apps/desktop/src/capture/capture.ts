import { desktopCapturer, systemPreferences } from "electron";
import { buildContext } from "./context";
import { extractScreenText } from "./ocr";
import { withTimeout } from "./timeout";

const CAPTURE_TIMEOUT_MS = 5000;

const PERMISSION_ERROR =
  "Screen recording is blocked. Allow it for Ted in System Settings > Privacy & Security > Screen & System Audio Recording, then restart Ted.";

export type ScreenContext =
  | { imageDataUrl: string; ocrText: string; timestamp: number }
  | { error: string };

/** Captures the main screen and its text. Always settles, never rejects. */
export async function captureScreenContext(): Promise<ScreenContext> {
  if (
    process.platform === "darwin" &&
    ["denied", "restricted"].includes(
      systemPreferences.getMediaAccessStatus("screen"),
    )
  ) {
    return { error: PERMISSION_ERROR };
  }

  try {
    const [primary] = await withTimeout(
      desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1920, height: 1080 },
      }),
      CAPTURE_TIMEOUT_MS,
      "Screen capture timed out. Please try again.",
    );

    if (!primary || primary.thumbnail.isEmpty()) {
      return { error: "No screen could be captured." };
    }

    const { text, timestamp } = buildContext(
      await extractScreenText(primary.thumbnail.toPNG()),
    );
    const jpeg = primary.thumbnail.toJPEG(75).toString("base64");

    return {
      imageDataUrl: `data:image/jpeg;base64,${jpeg}`,
      ocrText: text,
      timestamp,
    };
  } catch (err) {
    console.error("[Desktop] Screen capture failed:", err);
    return {
      error: err instanceof Error ? err.message : "Screen capture failed.",
    };
  }
}
