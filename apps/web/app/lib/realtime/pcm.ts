/**
 * Audio framing for Deepgram: interleaved Linear-16 PCM, little-endian,
 * 16 kHz, two channels (0 = microphone, 1 = system audio). Must match the
 * query parameters in apps/server/src/modules/realtime/deepgram.ts.
 */
export const TARGET_SAMPLE_RATE = 16000;

/**
 * Converts one channel to a lower sample rate. Each output sample averages the
 * input span it covers, which dampens frequencies that would otherwise alias.
 *
 * Keeps the leftover input between calls. The browser delivers 4096-sample
 * blocks, which is 1365.33 output samples at 48 kHz; rounding each block on its
 * own would lose audio and make timestamps drift.
 */
export class StreamResampler {
  private readonly ratio: number;
  private pending: Float32Array = new Float32Array(0);
  private offset = 0; // Fractional start position inside `pending`

  constructor(inputRate: number, outputRate: number = TARGET_SAMPLE_RATE) {
    this.ratio = inputRate / outputRate;
  }

  process(input: Float32Array): Float32Array {
    if (this.ratio === 1) return input.slice();

    const samples = new Float32Array(this.pending.length + input.length);
    samples.set(this.pending);
    samples.set(input, this.pending.length);

    if (this.ratio < 1) return this.interpolate(samples);

    const count = Math.max(
      0,
      Math.floor((samples.length - this.offset) / this.ratio),
    );
    const output = new Float32Array(count);

    for (let i = 0; i < count; i += 1) {
      const start = this.offset + i * this.ratio;
      const end = start + this.ratio;
      let sum = 0;
      for (let j = Math.floor(start); j < end && j < samples.length; j += 1) {
        const covered = Math.min(end, j + 1) - Math.max(start, j);
        sum += samples[j] * covered;
      }
      output[i] = sum / this.ratio;
    }

    this.keepFrom(samples, this.offset + count * this.ratio);
    return output;
  }

  /** Upsampling, for headsets that only deliver 8 kHz. */
  private interpolate(samples: Float32Array): Float32Array {
    const count = Math.max(
      0,
      Math.ceil((samples.length - 1 - this.offset) / this.ratio),
    );
    const output = new Float32Array(count);

    for (let i = 0; i < count; i += 1) {
      const position = this.offset + i * this.ratio;
      const index = Math.floor(position);
      const next = samples[index + 1] ?? samples[index];
      output[i] =
        samples[index] + (next - samples[index]) * (position - index);
    }

    this.keepFrom(samples, this.offset + count * this.ratio);
    return output;
  }

  private keepFrom(samples: Float32Array, position: number) {
    const whole = Math.min(samples.length, Math.floor(position));
    this.pending = samples.slice(whole);
    this.offset = position - whole;
  }
}

/** Interleaves two channels and encodes them as little-endian Int16. */
export function encodeStereoPcm16(
  left: Float32Array,
  right: Float32Array,
): ArrayBuffer {
  const frames = Math.min(left.length, right.length);
  const buffer = new ArrayBuffer(frames * 4);
  const view = new DataView(buffer);

  for (let i = 0; i < frames; i += 1) {
    view.setInt16(i * 4, toInt16(left[i]), true);
    view.setInt16(i * 4 + 2, toInt16(right[i]), true);
  }

  return buffer;
}

/** Loudness (RMS, 0 to 1) of both channels of an encoded chunk. */
export function measureLevels(chunk: ArrayBuffer): {
  mic: number;
  system: number;
} {
  const view = new DataView(chunk);
  const frames = Math.floor(chunk.byteLength / 4);
  if (frames === 0) return { mic: 0, system: 0 };

  let mic = 0;
  let system = 0;
  for (let i = 0; i < frames; i += 1) {
    mic += (view.getInt16(i * 4, true) / 0x8000) ** 2;
    system += (view.getInt16(i * 4 + 2, true) / 0x8000) ** 2;
  }
  return { mic: Math.sqrt(mic / frames), system: Math.sqrt(system / frames) };
}

function toInt16(value: number): number {
  const sample = Math.max(-1, Math.min(1, value));
  return Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff);
}
