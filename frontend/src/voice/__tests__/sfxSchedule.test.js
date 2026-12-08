import assert from "node:assert/strict";
import test from "node:test";
import { shouldInterruptSpeechForSfx } from "../sfxSchedule.js";

test("cues during speech pause the voice instead of mixing over it", () => {
  assert.equal(shouldInterruptSpeechForSfx({ position: "inline", progress: 0.02 }), true);
  assert.equal(shouldInterruptSpeechForSfx({ position: "throughout", progress: 0.08 }), true);
  assert.equal(shouldInterruptSpeechForSfx({ position: "before", ms: 0 }), true);
  assert.equal(shouldInterruptSpeechForSfx({ position: "inline", progress: 0.12 }), true);
  assert.equal(shouldInterruptSpeechForSfx({ position: "throughout", progress: 0.45 }), true);
});

test("after-speech SFX cues never interrupt speech", () => {
  assert.equal(shouldInterruptSpeechForSfx({ position: "after" }), false);
});
