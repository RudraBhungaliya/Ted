/** One block of samples per channel: microphone, then system audio. */
export type CaptureBlock = [Float32Array, Float32Array];

const PROCESSOR_NAME = "ted-capture";

/**
 * Runs on the audio thread, which delivers 128 frames at a time. Collects them
 * into larger blocks so that the page gets about 12 messages per second.
 */
const PROCESSOR_SOURCE = `
const BLOCK_FRAMES = 4096;

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.startBlock();
  }

  startBlock() {
    this.block = [new Float32Array(BLOCK_FRAMES), new Float32Array(BLOCK_FRAMES)];
    this.filled = 0;
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const frames = outputs[0][0].length;
    // A channel that is missing stays silent.
    for (let c = 0; c < 2; c += 1) {
      if (input[c]) this.block[c].set(input[c], this.filled);
    }
    this.filled += frames;

    if (this.filled >= BLOCK_FRAMES) {
      this.port.postMessage(this.block, this.block.map((data) => data.buffer));
      this.startBlock();
    }
    return true;
  }
}

registerProcessor("${PROCESSOR_NAME}", CaptureProcessor);
`;

/** Creates a node that posts a CaptureBlock whenever enough audio arrived. */
export async function createCaptureNode(
  context: AudioContext,
): Promise<AudioWorkletNode> {
  // A blob needs no separately served file, whatever hosts the page.
  const url = URL.createObjectURL(
    new Blob([PROCESSOR_SOURCE], { type: "text/javascript" }),
  );
  try {
    await context.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }

  return new AudioWorkletNode(context, PROCESSOR_NAME, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    channelCount: 2,
    channelCountMode: "explicit",
    channelInterpretation: "discrete",
  });
}
