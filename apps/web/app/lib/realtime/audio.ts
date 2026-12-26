import {
  acquireScreenShareStream,
  releaseScreenShareStream,
} from "../screen/capture";
import { encodeStereoPcm16, StreamResampler } from "./pcm";

export type AudioStartResult = {
  hasMicrophone: boolean;
  hasSystemAudio: boolean;
};

type ChunkHandler = (audio: ArrayBuffer) => void;

/** Captures microphone and system audio and emits stereo Linear-16 chunks. */
export class AudioEngine {
  private release: (() => void) | null = null;
  // Changes on every start and stop, so that a start which is still waiting
  // for a permission prompt notices that it was cancelled.
  private generation = 0;
  private capture: Promise<AudioStartResult> | null = null;
  private onChunk: ChunkHandler = () => {};

  /**
   * Starts capturing. If this engine already does, or is waiting for a
   * permission prompt, only the receiver of the audio changes.
   */
  start(onChunk: ChunkHandler): Promise<AudioStartResult> {
    this.onChunk = onChunk;
    if (!this.capture) {
      const capture = this.startCapture();
      this.capture = capture;
      // Let the next start try again after a failure.
      capture.catch(() => {
        if (this.capture === capture) this.capture = null;
      });
    }
    return this.capture;
  }

  private async startCapture(): Promise<AudioStartResult> {
    const generation = this.generation;

    // Every resource registers its cleanup as soon as it exists. Whatever
    // fails or gets cancelled later, nothing keeps the mic indicator on.
    const cleanups: Array<() => void> = [];
    const releaseAll = () => {
      for (const cleanup of cleanups.splice(0).reverse()) {
        try {
          cleanup();
        } catch (err) {
          console.warn("[AudioEngine] Cleanup step failed:", err);
        }
      }
    };
    const assertNotCancelled = () => {
      if (generation !== this.generation) {
        throw new Error("Audio capture was cancelled.");
      }
    };

    try {
      let micStream: MediaStream | null = null;
      let micError: unknown;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        cleanups.push(() => stream.getTracks().forEach((t) => t.stop()));
        micStream = stream;
      } catch (err) {
        console.warn("[AudioEngine] Microphone unavailable:", err);
        micError = err;
      }
      assertNotCancelled();

      let systemAudio: MediaStream | null = null;
      try {
        const stream = await acquireScreenShareStream(true);
        cleanups.push(() => releaseScreenShareStream());
        if (stream.getAudioTracks().length > 0) {
          systemAudio = new MediaStream(stream.getAudioTracks());
        }
      } catch (err) {
        console.warn("[AudioEngine] Screen share skipped or declined:", err);
      }
      assertNotCancelled();

      if (!micStream && !systemAudio) {
        throw micError instanceof DOMException &&
          micError.name === "NotAllowedError"
          ? new Error(
              "Microphone access is blocked. Allow it in your browser or system settings and try again.",
            )
          : new Error("No microphone or system audio is available.");
      }

      const context = new AudioContext();
      cleanups.push(() => void context.close());
      await context.resume();
      assertNotCancelled();

      // An input without a connected source is silent, so a missing microphone
      // or missing system audio needs no placeholder.
      const merger = context.createChannelMerger(2);
      const processor = context.createScriptProcessor(4096, 2, 2);
      const mute = context.createGain();
      mute.gain.value = 0;

      if (micStream) {
        context.createMediaStreamSource(micStream).connect(merger, 0, 0);
      }
      if (systemAudio) {
        context.createMediaStreamSource(systemAudio).connect(merger, 0, 1);
      }
      merger.connect(processor);
      // The processor only runs while it is connected to the destination.
      processor.connect(mute);
      mute.connect(context.destination);

      const micResampler = new StreamResampler(context.sampleRate);
      const systemResampler = new StreamResampler(context.sampleRate);

      processor.onaudioprocess = ({ inputBuffer }) => {
        const chunk = encodeStereoPcm16(
          micResampler.process(inputBuffer.getChannelData(0)),
          systemResampler.process(inputBuffer.getChannelData(1)),
        );
        if (chunk.byteLength > 0) this.onChunk(chunk);
      };
      cleanups.push(() => {
        processor.onaudioprocess = null;
        processor.disconnect();
        merger.disconnect();
        mute.disconnect();
      });

      this.release = releaseAll;
      return {
        hasMicrophone: Boolean(micStream),
        hasSystemAudio: Boolean(systemAudio),
      };
    } catch (err) {
      releaseAll();
      throw err;
    }
  }

  stop(): void {
    this.generation += 1;
    this.release?.();
    this.release = null;
    this.capture = null;
    this.onChunk = () => {};
  }
}
