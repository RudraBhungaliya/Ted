/** Loudness (RMS, 0 to 1) of both channels of a chunk from capture-worklet.js. */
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
