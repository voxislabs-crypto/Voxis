import test from "node:test";
import assert from "node:assert/strict";

import { createLiveCallTraceCollector } from "../liveCallTraceCollector.js";
import { disableVoiceStage, emitVoiceStage, onVoiceStage } from "../voiceTelemetry.js";

test("captures voice.stage events while collecting and stops on stop", () => {
  const collector = createLiveCallTraceCollector({ maxEvents: 10 });
  collector.start();
  emitVoiceStage({ event: "voice.stage", turnId: "turn-1", stage: "tts", durationMs: 5, outcome: "success" });
  emitVoiceStage({ event: "voice.stage", turnId: "turn-1", stage: "llm", durationMs: 7, outcome: "success" });
  assert.equal(collector.size, 2);

  collector.stop();
  emitVoiceStage({ event: "voice.stage", turnId: "turn-1", stage: "tts", durationMs: 5, outcome: "success" });
  assert.equal(collector.size, 2);

  collector.dispose();
});

test("bounds captured events to the configured maximum", () => {
  const collector = createLiveCallTraceCollector({ maxEvents: 2 });
  collector.start();
  emitVoiceStage({ event: "voice.stage", turnId: "turn-1", stage: "tts", durationMs: 5, outcome: "success" });
  emitVoiceStage({ event: "voice.stage", turnId: "turn-1", stage: "llm", durationMs: 7, outcome: "success" });
  emitVoiceStage({ event: "voice.stage", turnId: "turn-1", stage: "tts", durationMs: 5, outcome: "success" });
  assert.equal(collector.size, 2);

  collector.stop();
  collector.dispose();
});

test("exports captured events as JSONL and clears the buffer", () => {
  const collector = createLiveCallTraceCollector({ maxEvents: 10 });
  collector.start();
  emitVoiceStage({ event: "voice.stage", turnId: "turn-1", stage: "tts", durationMs: 5, outcome: "success" });
  const exported = collector.exportJsonl();
  assert.equal(exported.split("\n").length, 1);
  assert.equal(collector.size, 1);

  collector.clear();
  assert.equal(collector.size, 0);
  assert.equal(collector.exportJsonl(), "");

  collector.stop();
  collector.dispose();
});

test("captures nothing while not collecting and isolates emitter failures", () => {
  const collector = createLiveCallTraceCollector({ maxEvents: 10 });
  emitVoiceStage({ event: "voice.stage", turnId: "turn-1", stage: "tts", durationMs: 5, outcome: "success" });
  assert.equal(collector.size, 0);

  const failingCollector = createLiveCallTraceCollector({ maxEvents: 10 });
  failingCollector.start();
  const failingEmitter = onVoiceStage(() => {
    throw new Error("listener boom");
  });
  emitVoiceStage({ event: "voice.stage", turnId: "turn-1", stage: "tts", durationMs: 5, outcome: "success" });
  assert.equal(failingCollector.size, 1);
  failingEmitter();
  failingCollector.stop();
  failingCollector.dispose();

  disableVoiceStage();
});
