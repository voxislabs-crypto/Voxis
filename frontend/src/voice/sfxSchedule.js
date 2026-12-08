// computeSfxDelayMs returns milliseconds. Values at or under 30 used to be
// treated as seconds, so a burp 16ms into a short sentence was scheduled at
// 16 seconds and never played.

export function sfxTargetSeconds(delayMs) {
  const n = Number(delayMs);
  if (!Number.isFinite(n)) {
    return 0;
  }
  if (n < 0) {
    return -1;
  }
  return n / 1000;
}

export function sfxPauseBeforeMs(event) {
  const duration = Number(event?.pauseBeforeMs);
  if (!Number.isFinite(duration)) return 0;
  return Math.min(2000, Math.max(0, Math.round(duration)));
}

// Inline, throughout, and leading cues pause the voice so the effect is not
// mixed on top of the words. A cue marked after the line waits until speech ends.
export function shouldInterruptSpeechForSfx(event) {
  const position = String(event?.position || "inline").trim().toLowerCase();
  return position !== "after";
}
