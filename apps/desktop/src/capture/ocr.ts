import { createWorker, type Worker } from "tesseract.js";
import { app } from "electron";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { withTimeout } from "./timeout";

const require = createRequire(import.meta.url);
const workerPath = require.resolve("tesseract.js/src/worker-script/node/index.js");

const OCR_TIMEOUT_MS = 15_000;

let workerPromise: Promise<Worker> | null = null;

/** Uses the bundled language data, so OCR also works offline. */
function languageOptions() {
  const langPath = app.isPackaged ? process.resourcesPath : app.getAppPath();
  return existsSync(join(langPath, "eng.traineddata"))
    ? { langPath, gzip: false, cacheMethod: "none" }
    : { cachePath: app.getPath("userData") };
}

function getWorker(): Promise<Worker> {
  workerPromise ??= createWorker("eng", 1, {
    workerPath,
    logger: () => {},
    // Without a handler tesseract.js throws worker errors as uncaught ones.
    errorHandler: (err) => console.error("[OCR] Worker error:", err),
    ...languageOptions(),
  });
  return workerPromise;
}

/** Returns "" when OCR fails or takes too long; the image is still useful. */
export async function extractScreenText(image: Buffer): Promise<string> {
  try {
    const { data } = await withTimeout(
      getWorker().then((worker) => worker.recognize(image)),
      OCR_TIMEOUT_MS,
      "OCR timed out",
    );
    return data.text.trim();
  } catch (err) {
    console.error("[OCR]", err);
    // The worker may be stuck, so the next capture starts a new one.
    void terminateOcrWorker();
    return "";
  }
}

export async function terminateOcrWorker(): Promise<void> {
  const current = workerPromise;
  workerPromise = null;
  try {
    await (await current)?.terminate();
  } catch {
    // It never started
  }
}
