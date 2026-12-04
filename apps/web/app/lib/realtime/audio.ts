import {
  acquireScreenShareStream,
  releaseScreenShareStream,
} from "../screen/capture";

const TARGET_SAMPLE_RATE = 16000;

export class AudioEngine {
  private audioContext: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private screenSource: MediaStreamAudioSourceNode | null = null;
  private silenceSource: AudioBufferSourceNode | null = null;
  private merger: ChannelMergerNode | null = null;
  private micStream: MediaStream | null = null;
  private screenStream: MediaStream | null = null;
  private silentGain: GainNode | null = null;

  private logCounter = 0;

  private rms(buf: Float32Array): number {
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    return Math.sqrt(sum / buf.length);
  }

  async start(
    onChunk: (audio: Uint8Array) => void,
  ): Promise<{ hasSystemAudio: boolean }> {
    const micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.micStream = micStream;

    let screenStream: MediaStream | null = null;
    try {
      screenStream = await acquireScreenShareStream(true);
      const audioTracks = screenStream.getAudioTracks();
      console.log("[AudioEngine] Screen audio tracks:", audioTracks.length);
    } catch (err) {
      console.warn("[AudioEngine] Screen stream acquisition skipped or declined:", err);
    }
    this.screenStream = screenStream;

    this.audioContext = new AudioContext();
    await this.audioContext.resume();

    const inputSampleRate = this.audioContext.sampleRate;
    this.merger = this.audioContext.createChannelMerger(2);

    this.micSource = this.audioContext.createMediaStreamSource(micStream);
    this.micSource.connect(this.merger, 0, 0);

    const hasSystemAudio = Boolean(
      screenStream && screenStream.getAudioTracks().length > 0,
    );

    if (hasSystemAudio && screenStream) {
      this.screenSource = this.audioContext.createMediaStreamSource(screenStream);
      this.screenSource.connect(this.merger, 0, 1);
      console.log("[AudioEngine] System audio connected to channel 1.");
    } else {
      const silenceBuffer = this.audioContext.createBuffer(1, 1, inputSampleRate);
      const silenceSource = this.audioContext.createBufferSource();
      silenceSource.buffer = silenceBuffer;
      silenceSource.loop = true;
      silenceSource.start();
      silenceSource.connect(this.merger, 0, 1);
      this.silenceSource = silenceSource;
      console.warn("[AudioEngine] Channel 1 filled with silence — no system audio available.");
    }

    this.processor = this.audioContext.createScriptProcessor(4096, 2, 2);

    this.silentGain = this.audioContext.createGain();
    this.silentGain.gain.value = 0;

    this.merger.connect(this.processor);
    this.processor.connect(this.silentGain);
    this.silentGain.connect(this.audioContext.destination);

    this.processor.onaudioprocess = (event: AudioProcessingEvent) => {
      const micChannel = event.inputBuffer.getChannelData(0);
      const systemChannel =
        event.inputBuffer.numberOfChannels > 1
          ? event.inputBuffer.getChannelData(1)
          : new Float32Array(micChannel.length);

      const downsampledMic = this.downsample(
        micChannel,
        inputSampleRate,
        TARGET_SAMPLE_RATE,
      );
      const downsampledSystem = this.downsample(
        systemChannel,
        inputSampleRate,
        TARGET_SAMPLE_RATE,
      );

      this.logCounter++;
      if (this.logCounter % 16 === 0) {
        const micEnergy = this.rms(downsampledMic);
        const sysEnergy = this.rms(downsampledSystem);
        console.log(
          `[AudioEngine] mic RMS=${micEnergy.toFixed(4)}  system RMS=${sysEnergy.toFixed(4)}`,
        );
      }

      const interleaved = this.interleave(downsampledMic, downsampledSystem);
      onChunk(new Uint8Array(this.float32ToPCM16(interleaved)));
    };

    return { hasSystemAudio };
  }

  stop(): void {
    this.processor?.disconnect();
    this.micSource?.disconnect();
    this.screenSource?.disconnect();
    try {
      this.silenceSource?.stop();
    } catch {}
    this.silenceSource?.disconnect();
    this.merger?.disconnect();
    this.silentGain?.disconnect();

    this.micStream?.getTracks().forEach((t) => t.stop());
    releaseScreenShareStream();

    void this.audioContext?.close();

    this.processor = null;
    this.micSource = null;
    this.screenSource = null;
    this.silenceSource = null;
    this.merger = null;
    this.silentGain = null;
    this.micStream = null;
    this.screenStream = null;
    this.audioContext = null;
  }

  private interleave(left: Float32Array, right: Float32Array): Float32Array {
    const length = left.length + right.length;
    const result = new Float32Array(length);
    let index = 0;
    let inputIndex = 0;
    while (index < length) {
      result[index++] = left[inputIndex];
      result[index++] = right[inputIndex];
      inputIndex++;
    }
    return result;
  }

  private downsample(
    input: Float32Array,
    inputRate: number,
    outputRate: number,
  ): Float32Array {
    if (inputRate === outputRate) return input;
    const ratio = inputRate / outputRate;
    const outputLength = Math.floor(input.length / ratio);
    const output = new Float32Array(outputLength);
    for (let i = 0; i < outputLength; i++) {
      const position = i * ratio;
      const index = Math.floor(position);
      const fraction = position - index;
      const sample0 = input[index] ?? 0;
      const sample1 = input[index + 1] ?? sample0;
      output[i] = sample0 + (sample1 - sample0) * fraction;
    }
    return output;
  }

  private float32ToPCM16(input: Float32Array): ArrayBuffer {
    const buffer = new ArrayBuffer(input.length * 2);
    const view = new DataView(buffer);
    for (let i = 0; i < input.length; i++) {
      const sample = Math.max(-1, Math.min(1, input[i]));
      view.setInt16(i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    }
    return buffer;
  }
}
