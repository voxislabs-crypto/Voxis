import test from "node:test";
import assert from "node:assert/strict";

import { createLiveCallCaptureAdapter } from "../CaptureAdapter.js";

class MockSpeechRecognition {
  static instances = [];
  constructor() {
    MockSpeechRecognition.instances.push(this);
    this.continuous = false;
    this.interimResults = false;
    this.lang = "";
    this.onstart = null;
    this.onresult = null;
    this.onerror = null;
    this.onend = null;
    this.started = false;
    this.stopped = false;
    this.aborted = false;
    this.startCalls = 0;
  }
  start() {
    this.startCalls += 1;
    this.started = true;
  }
  stop() {
    this.stopped = true;
    this.emitEnd();
  }
  abort() {
    this.aborted = true;
    this.emitEnd();
  }
  emitEnd() {
    this.onend?.();
  }
}

function createFakeTimers() {
  let nowMs = 0;
  let nextId = 1;
  const timers = new Map();

  function setTimer(fn, ms) {
    const id = nextId;
    nextId += 1;
    timers.set(id, { fn, at: nowMs + Number(ms) });
    return id;
  }

  function clearTimer(id) {
    timers.delete(id);
  }

  function pending() {
    return timers.size;
  }

  function advance(ms) {
    const target = nowMs + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) {
        break;
      }
      timers.delete(due[0]);
      nowMs = Math.max(nowMs, due[1].at);
      due[1].fn();
    }
    nowMs = target;
  }

  return { setTimer, clearTimer, now: () => nowMs, advance, pending };
}

function installSpeechRecognitionMock() {
  globalThis.window = { SpeechRecognition: MockSpeechRecognition };
}

function createHearingStub() {
  const calls = { reset: 0, resumeListening: 0, finishSegment: 0, pushResults: 0 };
  const hearing = {
    calls,
    reset() {
      calls.reset += 1;
    },
    resumeListening() {
      calls.resumeListening += 1;
    },
    finishSegment() {
      calls.finishSegment += 1;
    },
    pushResults(results) {
      calls.pushResults += 1;
      hearing.lastResults = results;
    },
  };
  return hearing;
}

function createAdapter(overrides = {}) {
  const timers = createFakeTimers();
  const hearing = createHearingStub();
  const state = {
    transcripts: [],
    errors: [],
    statuses: [],
  };
  const adapter = createLiveCallCaptureAdapter({
    onTranscript: (results) => state.transcripts.push(results),
    onError: (error) => state.errors.push(error),
    onStatus: (status) => state.statuses.push(status),
    active: () => true,
    playing: () => false,
    hearing: () => hearing,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    ...overrides,
  });
  return { adapter, timers, hearing, state };
}

test("initializes recognition with phone capture settings and forwards transcripts", () => {
  installSpeechRecognitionMock();
  MockSpeechRecognition.instances.length = 0;
  const { adapter, hearing, state } = createAdapter();

  adapter.start();
  const instance = MockSpeechRecognition.instances.at(-1);
  assert.equal(instance.continuous, true);
  assert.equal(instance.interimResults, true);
  assert.equal(instance.lang, "en-US");
  assert.equal(instance.started, true);
  assert.equal(hearing.calls.resumeListening, 1);

  instance.onresult({ results: [[{ transcript: "hey voxis" }]] });
  assert.equal(state.transcripts.length, 1);
  assert.deepEqual(state.transcripts[0], [[{ transcript: "hey voxis" }]]);
});

test("prevents duplicate recognition instances", () => {
  installSpeechRecognitionMock();
  MockSpeechRecognition.instances.length = 0;
  const { adapter } = createAdapter();

  adapter.start();
  adapter.start();
  assert.equal(MockSpeechRecognition.instances.length, 1);
});

test("does not start when inactive or held, and resumes after release", () => {
  installSpeechRecognitionMock();
  MockSpeechRecognition.instances.length = 0;
  const { adapter, state } = createAdapter({ active: () => false });
  adapter.start();
  assert.equal(MockSpeechRecognition.instances.length, 0);

  const heldAdapter = createLiveCallCaptureAdapter({
    onTranscript: () => {},
    onError: () => {},
    onStatus: () => {},
    active: () => true,
    playing: () => false,
    hearing: () => createHearingStub(),
    setTimer: () => 1,
    clearTimer: () => {},
  });
  heldAdapter.hold();
  heldAdapter.start();
  assert.equal(MockSpeechRecognition.instances.length, 0);

  const activeAdapter = createLiveCallCaptureAdapter({
    onTranscript: () => {},
    onError: () => {},
    onStatus: () => {},
    active: () => true,
    playing: () => false,
    hearing: () => createHearingStub(),
    setTimer: () => 1,
    clearTimer: () => {},
  });
  activeAdapter.start();
  activeAdapter.release();
  assert.equal(MockSpeechRecognition.instances.length, 1);
});

test("suppresses transcript forwarding while held, paused, playing, or inactive, and resumes after release", () => {
  installSpeechRecognitionMock();
  MockSpeechRecognition.instances.length = 0;
  const { adapter, state } = createAdapter();

  adapter.start();
  let instance = MockSpeechRecognition.instances.at(-1);
  instance.onresult({ results: [[{ transcript: "hello" }]] });
  assert.equal(state.transcripts.length, 1);

  adapter.hold();
  instance = MockSpeechRecognition.instances.at(-1);
  instance.onresult({ results: [[{ transcript: "hello" }]] });
  assert.equal(state.transcripts.length, 1);

  adapter.release();
  instance = MockSpeechRecognition.instances.at(-1);
  instance.onresult({ results: [[{ transcript: "hello" }]] });
  assert.equal(state.transcripts.length, 2);
});

test("suppresses transcript forwarding and restart while playback is active", () => {
  installSpeechRecognitionMock();
  MockSpeechRecognition.instances.length = 0;
  const { adapter, timers, hearing, state } = createAdapter({ playing: () => true });

  adapter.start();
  const instance = MockSpeechRecognition.instances.at(-1);
  instance.onresult({ results: [[{ transcript: "hello" }]] });
  assert.equal(state.transcripts.length, 0);
  assert.equal(hearing.calls.finishSegment, 0);

  instance.emitEnd();
  assert.equal(timers.pending(), 0);

  adapter.release();
});

test("schedules a recognition restart after onend and cancels it on hold", () => {
  installSpeechRecognitionMock();
  MockSpeechRecognition.instances.length = 0;
  const { adapter, timers } = createAdapter();
  adapter.start();
  const first = MockSpeechRecognition.instances.at(-1);
  assert.equal(first.startCalls, 1);

  first.emitEnd();
  assert.equal(timers.pending(), 1);
  timers.advance(49);
  assert.equal(MockSpeechRecognition.instances.length, 1);
  timers.advance(1);
  assert.equal(MockSpeechRecognition.instances.length, 2);
  assert.equal(MockSpeechRecognition.instances.at(-1).started, true);
});

test("cancels the restart timer on hold and stops cleanly", () => {
  installSpeechRecognitionMock();
  MockSpeechRecognition.instances.length = 0;
  const { adapter, timers } = createAdapter();
  adapter.start();
  const first = MockSpeechRecognition.instances.at(-1);
  first.emitEnd();
  assert.equal(timers.pending(), 1);

  adapter.hold();
  assert.equal(timers.pending(), 0);

  adapter.stop();
  assert.equal(timers.pending(), 0);
});

test("handles recognition errors and tears capture down", () => {
  installSpeechRecognitionMock();
  MockSpeechRecognition.instances.length = 0;
  const { adapter, state } = createAdapter();
  adapter.start();
  const instance = MockSpeechRecognition.instances.at(-1);

  instance.onerror({ error: "not-allowed" });
  assert.equal(state.statuses.length, 1);
  assert.equal(state.statuses[0].type, "error");
  assert.equal(state.errors.length, 1);
  assert.equal(instance.stopped, true);

  adapter.start();
  assert.equal(MockSpeechRecognition.instances.length, 2);
});

test("reports start failures and cleans up", () => {
  installSpeechRecognitionMock();
  MockSpeechRecognition.instances.length = 0;
  class FailingSpeechRecognition {
    constructor() {
      MockSpeechRecognition.instances.push(this);
      this.continuous = false;
      this.interimResults = false;
      this.lang = "";
      this.started = false;
    }
    start() {
      throw new Error("boom");
    }
  }
  globalThis.window = { SpeechRecognition: FailingSpeechRecognition };
  const { adapter, state } = createAdapter();

  adapter.start();
  assert.equal(state.statuses.length, 1);
  assert.equal(state.statuses[0].message, "Unable to start microphone capture in this browser.");
  assert.equal(MockSpeechRecognition.instances.length, 1);
});

test("disposes the adapter so it cannot start again", () => {
  installSpeechRecognitionMock();
  MockSpeechRecognition.instances.length = 0;
  const { adapter } = createAdapter();
  adapter.start();
  adapter.dispose();
  adapter.start();
  assert.equal(MockSpeechRecognition.instances.length, 1);
});

test("mute aborts recognition, suppresses transcripts, and unmute restarts cleanly", () => {
  installSpeechRecognitionMock();
  MockSpeechRecognition.instances.length = 0;
  const { adapter, hearing, state } = createAdapter();

  adapter.start();
  const first = MockSpeechRecognition.instances.at(-1);
  first.onresult({ results: [[{ transcript: "before mute" }]] });
  assert.equal(state.transcripts.length, 1);

  assert.equal(adapter.setMuted(true), true);
  assert.equal(adapter.isMuted(), true);
  assert.equal(first.aborted, true, "the live recognition session is aborted");
  assert.equal(hearing.calls.reset, 1, "buffered hearing is dropped on mute");
  assert.equal(hearing.calls.finishSegment, 0, "mute does not finalize a segment");

  first.onresult({ results: [[{ transcript: "while muted" }]] });
  assert.equal(state.transcripts.length, 1, "muted recognition delivers nothing");

  assert.equal(adapter.setMuted(false), false);
  const second = MockSpeechRecognition.instances.at(-1);
  assert.notEqual(second, first);
  assert.equal(second.started, true, "unmute starts a fresh recognition session");
  second.onresult({ results: [[{ transcript: "after unmute" }]] });
  assert.equal(state.transcripts.length, 2);
  assert.deepEqual(state.transcripts[1], [[{ transcript: "after unmute" }]]);

  adapter.dispose();
});

test("a muted adapter does not schedule a recognition restart", () => {
  installSpeechRecognitionMock();
  MockSpeechRecognition.instances.length = 0;
  const { adapter, timers } = createAdapter();

  adapter.start();
  adapter.setMuted(true);
  const instance = MockSpeechRecognition.instances.at(-1);
  instance.emitEnd();
  assert.equal(timers.pending(), 0, "no restart while muted");

  adapter.setMuted(false);
  assert.equal(timers.pending(), 0);
  assert.equal(MockSpeechRecognition.instances.at(-1).started, true);
  adapter.dispose();
});
