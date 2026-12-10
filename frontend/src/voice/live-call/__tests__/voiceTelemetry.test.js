import test from "node:test";
import assert from "node:assert/strict";

import {
  disableVoiceStage,
  enableVoiceStage,
  emitVoiceStage,
  onVoiceStage,
  voiceMonotonicNow,
} from "../voiceTelemetry.js";

test("voice.stage emitter is inert by default and only notifies enabled listeners", () => {
  const events = [];
  const unsubscribe = onVoiceStage((event) => events.push(event));
  emitVoiceStage({ event: "voice.stage", turnId: "turn-1", stage: "tts", durationMs: 5, outcome: "success" });
  assert.equal(events.length, 0);

  enableVoiceStage();
  emitVoiceStage({ event: "voice.stage", turnId: "turn-1", stage: "tts", durationMs: 5, outcome: "success" });
  emitVoiceStage({ event: "voice.stage", turnId: "turn-1", stage: "tts", durationMs: 9, outcome: "failure" });
  assert.equal(events.length, 2);

  assert.ok(Number.isFinite(events[0].timestampMs));
  assert.ok(Number.isFinite(events[1].timestampMs));
  unsubscribe();
  disableVoiceStage();
  emitVoiceStage({ event: "voice.stage", turnId: "turn-1", stage: "tts", durationMs: 5, outcome: "success" });
  assert.equal(events.length, 2);
});

test("voice.stage emitter swallows listener errors and still delivers to other listeners", () => {
  enableVoiceStage();
  const events = [];
  const throwing = onVoiceStage(() => {
    throw new Error("listener boom");
  });
  const safe = onVoiceStage((event) => events.push(event));

  emitVoiceStage({ event: "voice.stage", turnId: "turn-1", stage: "tts", durationMs: 5, outcome: "success" });
  emitVoiceStage({ event: "voice.stage", turnId: "turn-1", stage: "tts", durationMs: 5, outcome: "success" });

  assert.equal(events.length, 2);
  throwing();
  safe();
  disableVoiceStage();
});

test("voiceMonotonicNow returns a numeric millisecond timestamp", () => {
  const now = voiceMonotonicNow();
  assert.equal(typeof now, "number");
  assert.ok(now > 0);
});
