import { extractTextFromImage, terminateOCRWorker } from "./ocr";
import { apiClient, getApiOrigin, getAuthHeaders } from "../api/client";

const DEFAULT_SCREEN_ANALYSIS_INTERVAL_MS = 3000;
const API_BASE_URL = `${getApiOrigin()}/api`;

let screenShareStream: MediaStream | null = null;
let screenShareConsumers = 0;
let screenSharePrompt: Promise<MediaStream> | null = null;

export type ScreenAnalysisResponse = {
  headline?: string;
  analysis?: string;
  suggestedAction?: string;
  isCodingQuestion?: boolean;
  suggestedAnswer?: string;
  ocrText?: string;
};

type ScreenCaptureLoopOptions = {
  sessionId: string;
  getTranscript: () => string;
  onAnalysis?: (analysis: ScreenAnalysisResponse) => void;
  onError?: (message: string) => void;
  intervalMs?: number;
};

export type ScreenCaptureLoop = {
  stop: () => void;
  captureNow: () => Promise<void>;
};

export async function acquireScreenShareStream(audio = false) {
  if (screenShareStream) {
    screenShareConsumers += 1;
    return screenShareStream;
  }

  if (!screenSharePrompt) {
    screenSharePrompt = navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: 15,
      },
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    } as DisplayMediaStreamOptions);
  }

  try {
    screenShareStream = await screenSharePrompt;
  } finally {
    screenSharePrompt = null;
  }
  screenShareConsumers += 1;

  // Both callers of a shared prompt get here; only the first sets up tracks.
  if (screenShareConsumers > 1) return screenShareStream;

  const stream = screenShareStream;
  const audioTracks = stream.getAudioTracks();
  console.log("[ScreenCapture] Stream acquired. Audio tracks:", audioTracks.length);

  if (audio && audioTracks.length === 0) {
    console.warn(
      "[ScreenCapture] No system audio captured. Check 'Share tab audio' or 'Share system audio' in the prompt.",
    );
  }

  stream.getTracks().forEach((track) => {
    track.addEventListener("ended", () => {
      if (screenShareStream === stream) releaseScreenShareStream(true);
    });
  });

  return stream;
}

export function releaseScreenShareStream(force = false) {
  if (!force && screenShareConsumers > 0) {
    screenShareConsumers -= 1;
  }

  if (!force && screenShareConsumers > 0) {
    return;
  }

  screenShareStream?.getTracks().forEach((track) => track.stop());
  screenShareStream = null;
  screenSharePrompt = null;
  screenShareConsumers = 0;
}

async function captureFrame(video: HTMLVideoElement) {
  const width = video.videoWidth;
  const height = video.videoHeight;

  if (!width || !height) {
    throw new Error("Screen capture is not ready yet.");
  }

  const maxWidth = 1280;
  const scale = Math.min(1, maxWidth / width);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(width * scale));
  canvas.height = Math.max(1, Math.floor(height * scale));

  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Unable to create capture canvas.");
  }

  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.72);
}

async function postScreenAnalysis(payload: {
  sessionId: string;
  transcript: string;
  image?: string;
  ocrText?: string;
}): Promise<ScreenAnalysisResponse | null> {
  const response = await fetch(`${API_BASE_URL}/screen/analyze`, {
    method: "POST",
    credentials: "include",
    headers: getAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errJson = await response.json().catch(() => null);
    throw new Error(errJson?.message || "Screen analysis request failed.");
  }

  const data = (await response.json()) as {
    analysis?: ScreenAnalysisResponse;
  };

  return data.analysis ?? null;
}

export async function analyzeDesktopScreenNow(options: {
  sessionId: string;
  transcript: string;
}): Promise<ScreenAnalysisResponse | null> {
  const desktopControls = (window as any).desktopControls;
  if (desktopControls?.captureScreenContext) {
    const capture = (await desktopControls.captureScreenContext()) as {
      imageDataUrl?: string;
      ocrText?: string;
      error?: string;
    } | null;

    if (capture?.error) {
      throw new Error(capture.error);
    }

    if (capture && (capture.imageDataUrl || capture.ocrText)) {
      return postScreenAnalysis({
        sessionId: options.sessionId,
        transcript: options.transcript,
        image: capture.imageDataUrl,
        ocrText: capture.ocrText,
      });
    }
  }
  return null;
}

type ScreenShot = { image?: string; ocrText?: string };

/** One screenshot: from the desktop app, or else through screen sharing. */
async function captureScreenOnce(): Promise<ScreenShot> {
  const desktopControls = (window as any).desktopControls;
  if (desktopControls?.captureScreenContext) {
    const capture = await desktopControls.captureScreenContext();
    if (capture?.error) throw new Error(capture.error);
    return { image: capture?.imageDataUrl, ocrText: capture?.ocrText };
  }

  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = await acquireScreenShareStream(false);
  try {
    await video.play();
    const image = await captureFrame(video);
    return { image, ocrText: await extractTextFromImage(image) };
  } finally {
    video.srcObject = null;
    releaseScreenShareStream();
  }
}

/** Sends the screen to be solved. The answer arrives in the live session. */
export async function solveScreenProblem(sessionId: string): Promise<void> {
  const { image, ocrText } = await captureScreenOnce();
  await apiClient.post("/screen/solve", {
    sessionId,
    image,
    ocrText: ocrText?.slice(0, 20_000),
  });
}

export async function startScreenAnalysisLoop(
  options: ScreenCaptureLoopOptions,
): Promise<ScreenCaptureLoop> {
  const stream = await acquireScreenShareStream(false);

  const video = document.createElement("video");
  video.autoplay = true;
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;

  try {
    await video.play();
  } catch (err) {
    releaseScreenShareStream();
    throw err;
  }

  let stopped = false;
  let isSending = false;
  let lastOcrText = "";
  let lastSentAt = 0;
  const intervalMs = options.intervalMs ?? DEFAULT_SCREEN_ANALYSIS_INTERVAL_MS;

  const sendFrame = async (force = false) => {
    // OCR and analysis can take longer than the interval.
    if (stopped || isSending) return;
    isSending = true;

    try {
      const image = await captureFrame(video);
      const ocrText = await extractTextFromImage(image);
      const now = Date.now();

      if (
        !force &&
        ocrText &&
        ocrText === lastOcrText &&
        now - lastSentAt < 12000
      ) {
        return;
      }

      lastOcrText = ocrText;
      lastSentAt = now;

      const analysis = await postScreenAnalysis({
        sessionId: options.sessionId,
        transcript: options.getTranscript(),
        image,
        ocrText,
      });

      if (analysis) {
        options.onAnalysis?.(analysis);
      }
    } catch (error) {
      options.onError?.(
        error instanceof Error ? error.message : "Screen analysis failed.",
      );
    } finally {
      isSending = false;
    }
  };

  await sendFrame(true);

  const timer = window.setInterval(() => {
    void sendFrame(false);
  }, intervalMs);

  return {
    captureNow: () => sendFrame(true),
    stop: () => {
      if (stopped) return;
      stopped = true;
      window.clearInterval(timer);
      releaseScreenShareStream();
      video.pause();
      video.srcObject = null;
      void terminateOCRWorker();
    },
  };
}
