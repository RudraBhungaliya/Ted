/**
 * Creates a node that posts its two input channels (microphone, system audio)
 * as chunks of encoded PCM, one ArrayBuffer per message. All the conversion
 * happens on the audio thread, in public/capture-worklet.js.
 */
export async function createCaptureNode(
  context: AudioContext,
): Promise<AudioWorkletNode> {
  await context.audioWorklet.addModule("/capture-worklet.js");

  return new AudioWorkletNode(context, "ted-capture", {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    channelCount: 2,
    channelCountMode: "explicit",
    channelInterpretation: "discrete",
  });
}
