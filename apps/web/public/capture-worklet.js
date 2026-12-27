/**
 * Audio capture, off the main thread: resamples the microphone and the system
 * audio and encodes them for Deepgram as interleaved Linear-16 PCM,
 * little-endian, 16 kHz, two channels (0 = microphone, 1 = system audio). Must
 * match the query parameters in apps/server/src/modules/realtime/deepgram.ts.
 *
 * Loaded by app/lib/realtime/capture-node.ts. Plain JavaScript, because the
 * browser loads this file as it is.
 */
const TARGET_SAMPLE_RATE = 16000;

/**
 * Input frames per message. The browser delivers 128 at a time; collecting them
 * keeps it to about 12 messages per second at 48 kHz.
 */
const BLOCK_FRAMES = 4096;

/**
 * Converts one channel to a lower sample rate. Each output sample averages the
 * input span it covers, which dampens frequencies that would otherwise alias.
 *
 * Keeps the leftover input between calls. A block of 4096 samples is 1365.33
 * output samples at 48 kHz; rounding each block on its own would lose audio and
 * make timestamps drift.
 */
export class StreamResampler {
  /**
   * @param {number} inputRate
   * @param {number} [outputRate]
   */
  constructor(inputRate, outputRate = TARGET_SAMPLE_RATE) {
    this.ratio = inputRate / outputRate;
    this.pending = new Float32Array(0);
    this.offset = 0; // Fractional start position inside `pending`
  }

  /**
   * @param {Float32Array} input
   * @returns {Float32Array}
   */
  process(input) {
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

  /**
   * Upsampling, for headsets that only deliver 8 kHz.
   * @param {Float32Array} samples
   */
  interpolate(samples) {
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

  /**
   * @param {Float32Array} samples
   * @param {number} position
   */
  keepFrom(samples, position) {
    const whole = Math.min(samples.length, Math.floor(position));
    this.pending = samples.slice(whole);
    this.offset = position - whole;
  }
}

/**
 * Interleaves two channels and encodes them as little-endian Int16.
 * @param {Float32Array} left
 * @param {Float32Array} right
 * @returns {ArrayBuffer}
 */
export function encodeStereoPcm16(left, right) {
  const frames = Math.min(left.length, right.length);
  const buffer = new ArrayBuffer(frames * 4);
  const view = new DataView(buffer);

  for (let i = 0; i < frames; i += 1) {
    view.setInt16(i * 4, toInt16(left[i]), true);
    view.setInt16(i * 4 + 2, toInt16(right[i]), true);
  }

  return buffer;
}

/** @param {number} value */
function toInt16(value) {
  const sample = Math.max(-1, Math.min(1, value));
  return Math.round(sample < 0 ? sample * 0x8000 : sample * 0x7fff);
}

// Only audio threads have these globals; the unit tests import this file too.
if (typeof AudioWorkletProcessor !== "undefined") {
  class CaptureProcessor extends AudioWorkletProcessor {
    constructor() {
      super();
      this.block = [
        new Float32Array(BLOCK_FRAMES),
        new Float32Array(BLOCK_FRAMES),
      ];
      this.filled = 0;
      this.resamplers = [
        new StreamResampler(sampleRate),
        new StreamResampler(sampleRate),
      ];
    }

    process(inputs, outputs) {
      const input = inputs[0];
      for (let c = 0; c < 2; c += 1) {
        // A channel that is missing is silent.
        if (input[c]) this.block[c].set(input[c], this.filled);
        else this.block[c].fill(0, this.filled);
      }
      this.filled += outputs[0][0].length;

      if (this.filled >= BLOCK_FRAMES) {
        this.filled = 0;
        const [mic, system] = this.block.map((samples, c) =>
          this.resamplers[c].process(samples),
        );
        const chunk = encodeStereoPcm16(mic, system);
        this.port.postMessage(chunk, [chunk]);
      }
      return true;
    }
  }

  registerProcessor("ted-capture", CaptureProcessor);
}
