import test from "node:test";
import assert from "node:assert/strict";

import {
  LIVEKIT_TURN_POLICY,
  containsWake,
  createLiveKitVoiceSession,
  endpointCommitDelayMs,
  shouldInterrupt,
  stripWake,
  textAfterWake,
} from "../VoiceSessionCoordinator.js";

// Minimal manual clock wired into the coordinator through its injectable
// timer hooks, mirroring the fake-timer behavior the backend session tests use.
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

async function flushMicrotasks() {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
}

test("commits a woken turn after the endpoint delay and strips the wake", async () => {
  const timers = createFakeTimers();
  const drafts = [];
  const playback = [];
  const phases = [];
  let calls = 0;
  let lastTranscript = null;
  const turn = async ({ transcript, messages }) => {
    calls += 1;
    lastTranscript = transcript;
    return { text: `echo ${transcript}`, audioUrl: "/api/internal/voice-audio/scripted" };
  };

  const session = createLiveKitVoiceSession({
    turn,
    onDraft: ({ text }) => drafts.push(text),
    onPhase: (phase) => phases.push(phase),
    onPlayback: (event) => playback.push(event),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  assert.equal(session.getPhase(), "idle");

  session.noteTranscript({ text: "hey voxis what is the harbor plan", final: true });
  assert.equal(calls, 0);
  assert.equal(drafts.at(-1), "what is the harbor plan");
  assert.equal(timers.pending(), 1);

  timers.advance(499);
  await flushMicrotasks();
  assert.equal(calls, 0);

  timers.advance(1);
  await flushMicrotasks();

  assert.equal(calls, 1);
  assert.equal(lastTranscript, "what is the harbor plan");
  assert.equal(playback.at(-1)?.audioUrl, "/api/internal/voice-audio/scripted");
  assert.ok(phases.includes("speaking"));

  session.stop();
});

test("drops transcripts while input is held and resumes after release", async () => {
  const timers = createFakeTimers();
  let calls = 0;
  let lastTranscript = null;
  const turn = async ({ transcript }) => {
    calls += 1;
    lastTranscript = transcript;
    return { text: "reply", audioUrl: "/a" };
  };

  const session = createLiveKitVoiceSession({
    turn,
    policy: { wakePhrase: "" },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  session.holdInput();
  session.noteTranscript({ text: "this is the speaker leaking into the mic", final: true });
  timers.advance(5000);
  await flushMicrotasks();
  assert.equal(calls, 0);

  session.releaseInput();
  session.noteTranscript({ text: "what is the harbor plan", final: true });
  timers.advance(600);
  await flushMicrotasks();

  assert.equal(calls, 1);
  assert.equal(lastTranscript, "what is the harbor plan");

  session.stop();
});

test("does not commit a turn after stop", async () => {
  const timers = createFakeTimers();
  let calls = 0;
  const turn = async () => {
    calls += 1;
    return { text: "reply", audioUrl: "/a" };
  };

  const session = createLiveKitVoiceSession({
    turn,
    policy: { wakePhrase: "" },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  session.noteTranscript({ text: "what is the harbor plan", final: true });
  timers.advance(600);
  await flushMicrotasks();
  assert.equal(calls, 1);

  session.stop();
  session.noteTranscript({ text: "another question", final: true });
  timers.advance(5000);
  await flushMicrotasks();
  assert.equal(calls, 1);

  assert.equal(session.getPhase(), "idle");
});

test("keeps the wake alias and interruption policy contract intact", () => {
  assert.equal(endpointCommitDelayMs(LIVEKIT_TURN_POLICY), 500);
  assert.equal(containsWake("hey focus open the door", LIVEKIT_TURN_POLICY.wakePhrase), true);
  assert.equal(stripWake("hey voxis what is the harbor plan", LIVEKIT_TURN_POLICY.wakePhrase), "what is the harbor plan");
  assert.equal(textAfterWake("hello hello focus open the door", LIVEKIT_TURN_POLICY.wakePhrase), "open the door");
  assert.equal(
    shouldInterrupt({
      speechMs: 900,
      wordCount: 3,
      interruption: LIVEKIT_TURN_POLICY.interruption,
    }),
    true,
  );
});
