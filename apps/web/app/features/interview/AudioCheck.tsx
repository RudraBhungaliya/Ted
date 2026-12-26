"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, Loader2, X } from "lucide-react";
import { realtimeApi, type TranscriptionCheck } from "../../lib/api/endpoints";
import { AudioEngine, type AudioStartResult } from "../../lib/realtime/audio";
import { measureLevels } from "../../lib/realtime/pcm";

const LISTEN_MS = 10_000;
// Background noise stays below this; normal speech is well above it.
const MIC_THRESHOLD = 0.01;
// Loopback audio is digitally silent while nothing plays.
const SYSTEM_THRESHOLD = 0.001;
const SLOW_CONNECTION_MS = 1500;

type RowState = "waiting" | "ok" | "warning" | "error";

function Row({
  state,
  title,
  detail,
  level,
}: {
  state: RowState;
  title: string;
  detail: string;
  level?: number;
}) {
  return (
    <div className="flex gap-2.5 rounded-xl border border-stone-200 bg-white p-2.5 text-left">
      <span className="mt-0.5 flex-none">
        {state === "ok" && <Check className="h-3.5 w-3.5 text-emerald-600" />}
        {state === "waiting" && (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-stone-400" />
        )}
        {state === "warning" && (
          <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
        )}
        {state === "error" && <X className="h-3.5 w-3.5 text-rose-600" />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-xs font-semibold text-stone-900">{title}</div>
        <div className="text-[11px] leading-snug text-stone-500">{detail}</div>
        {level !== undefined && (
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-stone-100">
            <div
              className="h-full rounded-full bg-emerald-500 transition-[width] duration-100"
              // Speech is quiet in linear terms, so stretch the low end.
              style={{ width: `${Math.min(100, Math.sqrt(level) * 200)}%` }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Checks the microphone, the system audio and the speech service before a
 * session. The session takes over the running capture, so that the browser
 * does not ask for the screen a second time.
 */
export default function AudioCheck({
  onStart,
  onCancel,
}: {
  onStart: (audio: AudioEngine) => void;
  onCancel: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [capture, setCapture] = useState<AudioStartResult | null>(null);
  const [captureError, setCaptureError] = useState("");
  const [levels, setLevels] = useState({ mic: 0, system: 0 });
  const [heard, setHeard] = useState({ mic: false, system: false });
  const [timedOut, setTimedOut] = useState(false);
  const [speech, setSpeech] = useState<TranscriptionCheck | null>(null);
  const engineRef = useRef<AudioEngine | null>(null);

  useEffect(() => {
    const engine = new AudioEngine();
    engineRef.current = engine;
    let active = true;
    let timer: number | undefined;

    setCapture(null);
    setCaptureError("");
    setLevels({ mic: 0, system: 0 });
    setHeard({ mic: false, system: false });
    setTimedOut(false);
    setSpeech(null);

    engine
      .start((chunk) => {
        if (!active) return;
        const next = measureLevels(chunk);
        setLevels(next);
        setHeard((previous) => {
          const mic = previous.mic || next.mic > MIC_THRESHOLD;
          const system = previous.system || next.system > SYSTEM_THRESHOLD;
          return mic === previous.mic && system === previous.system
            ? previous
            : { mic, system };
        });
      })
      .then(
        (result) => {
          if (!active) return;
          setCapture(result);
          timer = window.setTimeout(() => setTimedOut(true), LISTEN_MS);
        },
        (err) => {
          if (!active) return;
          setCaptureError(
            err instanceof Error ? err.message : "Audio capture failed.",
          );
        },
      );

    realtimeApi.checkAudio().then(
      ({ transcription }) => active && setSpeech(transcription),
      (err) =>
        active &&
        setSpeech({
          ok: false,
          message:
            err instanceof Error ? err.message : "Ted's server is unreachable.",
        }),
    );

    return () => {
      active = false;
      window.clearTimeout(timer);
      // Null once the session has taken the capture over
      if (engineRef.current === engine) {
        engineRef.current = null;
        engine.stop();
      }
    };
  }, [attempt]);

  const handleStart = () => {
    const engine = engineRef.current;
    if (!engine) return;
    engineRef.current = null;
    onStart(engine);
  };

  const mic: [RowState, string] = captureError
    ? ["error", captureError]
    : !capture
      ? ["waiting", "Waiting for permission..."]
      : !capture.hasMicrophone
        ? ["error", "No microphone. Allow access or plug one in, then check again."]
        : heard.mic
          ? ["ok", "Ted can hear you."]
          : timedOut
            ? ["warning", "Nothing heard. Check that the right mic is selected and not muted."]
            : ["waiting", "Say something..."];

  const system: [RowState, string] = captureError
    ? ["error", "Not available."]
    : !capture
      ? ["waiting", "Waiting for screen sharing..."]
      : !capture.hasSystemAudio
        ? ["warning", "Not shared, so Ted will answer your microphone instead (Solo)."]
        : heard.system
          ? ["ok", "Ted can hear your computer."]
          : timedOut
            ? ["warning", "No sound heard. Play a video, or make sure the call is not muted."]
            : ["waiting", "Play any sound, such as a video..."];

  const transcription: [RowState, string] = !speech
    ? ["waiting", "Connecting..."]
    : !speech.ok
      ? ["error", speech.message]
      : speech.latencyMs > SLOW_CONNECTION_MS
        ? ["warning", `Connected, but slowly (${speech.latencyMs} ms). Answers may lag.`]
        : ["ok", `Connected in ${speech.latencyMs} ms.`];

  const states = [mic[0], system[0], transcription[0]];
  const isReady = states.every((state) => state === "ok");
  const hasProblem = states.some(
    (state) => state === "warning" || state === "error",
  );

  return (
    <div className="flex w-full flex-col gap-2">
      <Row
        state={mic[0]}
        title="Microphone"
        detail={mic[1]}
        level={capture?.hasMicrophone ? levels.mic : undefined}
      />
      <Row
        state={system[0]}
        title="System audio"
        detail={system[1]}
        level={capture?.hasSystemAudio ? levels.system : undefined}
      />
      <Row
        state={transcription[0]}
        title="Speech recognition"
        detail={transcription[1]}
      />

      <button
        type="button"
        onClick={handleStart}
        className="mt-1 w-full cursor-pointer rounded-xl bg-stone-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-stone-800"
      >
        {isReady ? "Start session" : "Start anyway"}
      </button>
      <div className="flex justify-center gap-4 text-[11px] font-medium text-stone-500">
        <button
          type="button"
          onClick={onCancel}
          className="cursor-pointer hover:text-stone-900"
        >
          Back
        </button>
        {hasProblem && (
          <button
            type="button"
            onClick={() => setAttempt((value) => value + 1)}
            className="cursor-pointer hover:text-stone-900"
          >
            Check again
          </button>
        )}
      </div>
    </div>
  );
}
