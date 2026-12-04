// A Fish Gateway WAV can declare a multi-gigabyte chunk. Rebuild it as a
// normal PCM file before the audio element sees it. An honest header is
// returned as the same blob.

import { canonicalPcmWav, pcmWavHeaderFits } from "./live-call/voiceTurnStreamContract.js";

const MAX_REMUX_BYTES = 96 * 1024 * 1024;

export async function playableAudioBlob(blob) {
  if (!(blob instanceof Blob) || blob.size < 44 || blob.size > MAX_REMUX_BYTES) {
    return blob;
  }
  const head = new Uint8Array(await blob.slice(0, 44).arrayBuffer());
  if (head[0] !== 0x52 || head[1] !== 0x49 || head[2] !== 0x46 || head[3] !== 0x46) {
    return blob;
  }
  if (pcmWavHeaderFits(head, blob.size)) {
    return blob;
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const playable = canonicalPcmWav(bytes);
  if (playable === bytes) {
    return blob;
  }
  return new Blob([playable], { type: "audio/wav" });
}
