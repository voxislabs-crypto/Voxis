import test from "node:test";
import assert from "node:assert/strict";

import {
  LIVEKIT_TURN_POLICY,
  LIVE_CALL_ENDPOINT_SILENCE_MS,
  containsWake,
  createLiveCallHearing,
  createLiveKitVoiceSession,
  endpointCommitDelayMs,
  shouldInterrupt,
  stripWake,
  textAfterWake,
} from "../VoiceSessionCoordinator.js";
// Minimal manual clock wired into the coordinator through its injectable
// timer hooks, mirroring the fake-timer behavior the backend session tests use. wired into the coordinator through its injectable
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

test("freezes an interrupted draft and passes acknowledged speech and interjection to the next turn", async () => {
  const timers = createFakeTimers();
  const calls = [];
  let releaseFirst;
  const first = new Promise((resolve) => { releaseFirst = resolve; });
  const session = createLiveKitVoiceSession({
    turn: (args) => {
      calls.push(args);
      if (calls.length === 1) return first;
      return Promise.resolve({ text: "Understood.", streamed: true });
    },
    trackDelivery: true,
    policy: { wakePhrase: "" },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });
  session.noteTranscript({ text: "Explain the plan", final: true });
  timers.advance(600);
  await flushMicrotasks();
  const firstTurn = calls[0];
  firstTurn.onTextDelta("First. Unheard");
  firstTurn.beginSpeaking();
  session.noteSegmentDelivered({ turnId: firstTurn.turnId, segmentId: "s0", text: "First." });
  session.noteSpeechStart();
  firstTurn.onTextDelta(" late text");
  assert.deepEqual(session.getAssistantTurnState(), {
    turnId: firstTurn.turnId,
    status: "interrupted",
    fullText: "First. Unheard",
    committedText: "",
    committedSegmentIds: [],
    interruptedAt: new Date(timers.now()).toISOString(),
    interjectionText: "",
    interjectionFinal: false,
  });
  session.noteSegmentAcknowledged({ turnId: firstTurn.turnId, segmentId: "s0", text: "First." });
  session.noteTranscript({ text: "Wait, change it", final: true });
  timers.advance(600);
  await flushMicrotasks();
  assert.equal(calls[1].previousInterruptedTurn.interjectionText, "Wait, change it");
  assert.equal(calls[1].previousInterruptedTurn.interjectionFinal, true);
  assert.equal(calls[1].previousInterruptedTurn.fullText, "First. Unheard");
  assert.equal(calls[1].previousInterruptedTurn.committedText, "First.");
  assert.deepEqual(calls[1].previousInterruptedTurn.committedSegmentIds, ["s0"]);
  assert.deepEqual(calls[1].messages.at(-1), { role: "assistant", content: "[Partial] First." });
  releaseFirst({ text: "First. Unheard late", streamed: true });
  await flushMicrotasks();
  assert.equal(calls[1].previousInterruptedTurn.fullText, "First. Unheard");
  session.stop();
});

test("reconciles an interruption during generation before any audio plays", async () => {
  const timers = createFakeTimers();
  const calls = [];
  const session = createLiveKitVoiceSession({
    turn: (args) => {
      calls.push(args);
      return new Promise(() => {});
    },
    trackDelivery: true,
    policy: { wakePhrase: "" },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });
  session.noteTranscript({ text: "Explain", final: true });
  timers.advance(600);
  await flushMicrotasks();
  calls[0].onTextDelta("A draft in progress");
  session.noteSpeechStart();
  session.noteSegment({ text: "Wait", utteranceId: 1, final: true });
  timers.advance(600);
  await flushMicrotasks();
  assert.equal(calls[1].transcript, "Wait");
  assert.equal(calls[1].previousInterruptedTurn.fullText, "A draft in progress");
  assert.equal(calls[1].previousInterruptedTurn.committedText, "");
  session.stop();
});

test("records delivered segments when playback is interrupted after generation", async () => {
  const timers = createFakeTimers();
  const replies = [];
  const calls = [];
  let turnId;
  const session = createLiveKitVoiceSession({
    turn: async (turn) => {
      calls.push(turn);
      turnId = turn.turnId;
      turn.beginSpeaking();
      return { text: "First. Unheard.", streamed: true };
    },
    trackDelivery: true,
    onDeliveredReply: (reply) => replies.push(reply),
    policy: { wakePhrase: "" },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });
  session.noteTranscript({ text: "Hello", final: true });
  timers.advance(600);
  await flushMicrotasks();
  assert.deepEqual(replies, []);
  session.noteSegmentDelivered({ turnId, text: "First." });
  session.noteSpeechStart();
  assert.equal(replies[0].text, "[Partial] First.");
  assert.equal(replies[0].complete, false);
  session.noteTranscript({ text: "Another question", final: true });
  timers.advance(600);
  await flushMicrotasks();
  assert.deepEqual(calls[1].messages, [
    { role: "user", content: "Hello" },
    { role: "assistant", content: "[Partial] First." },
  ]);
  session.stop();
});

test("records the delivered reply only after normal playback ends", async () => {
  const timers = createFakeTimers();
  const replies = [];
  let turnId;
  const session = createLiveKitVoiceSession({
    turn: async (turn) => {
      turnId = turn.turnId;
      turn.beginSpeaking();
      return { text: "First. Second.", streamed: true };
    },
    trackDelivery: true,
    onDeliveredReply: (reply) => replies.push(reply),
    policy: { wakePhrase: "" },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });
  session.noteTranscript({ text: "Hello", final: true });
  timers.advance(600);
  await flushMicrotasks();
  session.noteSegmentDelivered({ turnId, text: "First." });
  session.noteSegmentDelivered({ turnId, text: "Second." });
  assert.deepEqual(replies, []);
  session.notifyPlaybackEnded();
  assert.equal(replies[0].text, "First. Second.");
  assert.equal(replies[0].complete, true);
  assert.equal(session.getAssistantTurnState().status, "completed");
  session.stop();
});

test("keeps a resumed user utterance as a continuation when no draft has started", async () => {
  const timers = createFakeTimers();
  const calls = [];
  const session = createLiveKitVoiceSession({
    turn: (args) => {
      calls.push(args);
      return new Promise(() => {});
    },
    trackDelivery: true,
    policy: { wakePhrase: "" },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });
  session.noteTranscript({ text: "Open the door", final: true });
  timers.advance(600);
  await flushMicrotasks();
  session.noteSpeechStart({ utteranceId: 2 });
  session.noteSegment({ text: "and the window", utteranceId: 2, final: true });
  timers.advance(600);
  await flushMicrotasks();
  assert.equal(calls[1].transcript, "Open the door and the window");
  assert.equal(calls[1].previousInterruptedTurn, undefined);
  session.stop();
});

test("retains the original interrupted turn if its reconciliation is itself interrupted before generation", async () => {
  const timers = createFakeTimers();
  const calls = [];
  const session = createLiveKitVoiceSession({
    turn: (args) => {
      calls.push(args);
      return new Promise(() => {});
    },
    trackDelivery: true,
    policy: { wakePhrase: "" },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });
  session.noteTranscript({ text: "Explain", final: true });
  timers.advance(600);
  await flushMicrotasks();
  calls[0].onTextDelta("The original draft");
  calls[0].beginSpeaking();
  session.noteSpeechStart();
  session.noteTranscript({ text: "Wait", final: true });
  timers.advance(600);
  await flushMicrotasks();
  session.noteSpeechStart();
  session.noteTranscript({ text: "Actually, stop", final: true });
  timers.advance(600);
  await flushMicrotasks();
  assert.equal(calls[2].previousInterruptedTurn.fullText, "The original draft");
  assert.equal(calls[2].previousInterruptedTurn.interjectionText, "Actually, stop");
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

test("restores only the latest ten persisted user and assistant messages in chronological order", async () => {
  const timers = createFakeTimers();
  const restored = Array.from({ length: 12 }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "assistant",
    content: `persisted-${index}`,
    createdAt: `2026-12-01T08:${String(index).padStart(2, "0")}:00.000Z`,
    displayContent: "presentation-only",
  }));
  restored.splice(3, 0, {
    role: "system",
    content: "Not conversational history.",
    createdAt: "2026-12-01T08:03:00.000Z",
  });
  let submittedMessages = null;
  const session = createLiveKitVoiceSession({
    turn: async ({ messages }) => {
      submittedMessages = messages;
      return { text: "I remember the can.", audioUrl: "/a" };
    },
    initialMessages: restored,
    policy: { wakePhrase: "" },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  session.noteTranscript({ text: "What was the object?", final: true });
  timers.advance(600);
  await flushMicrotasks();

  assert.deepEqual(submittedMessages, restored
    .filter((message) => message.role !== "system")
    .slice(-10)
    .map(({ role, content, createdAt }) => ({ role, content, createdAt })));
  session.stop();
});

test("emits a turn.accepted stage with an opaque turn id and propagates it to the brain", async () => {
  const timers = createFakeTimers();
  const accepted = [];
  const turns = [];
  const turn = async ({ transcript, messages, turnId, acceptedAt }) => {
    turns.push({ transcript, messages, turnId, acceptedAt });
    return { text: `echo ${transcript}`, audioUrl: "/api/internal/voice-audio/scripted" };
  };

  const session = createLiveKitVoiceSession({
    turn,
    onDraft: () => {},
    onPhase: () => {},
    onPlayback: () => {},
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
    emitStage: (event) => accepted.push(event),
  });

  session.noteTranscript({ text: "hey voxis what is the harbor plan", final: true });
  timers.advance(500);
  await flushMicrotasks();

  assert.equal(turns.length, 1);
  assert.equal(typeof turns[0].turnId, "string");
  assert.ok(turns[0].turnId.length > 0);
  assert.equal(typeof turns[0].acceptedAt, "number");
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].event, "voice.stage");
  assert.equal(accepted[0].stage, "turn.accepted");
  assert.equal(accepted[0].outcome, "success");
  assert.equal(accepted[0].turnId, turns[0].turnId);
  assert.equal(typeof accepted[0].durationMs, "number");
  assert.equal(typeof accepted[0].timestampMs, "number");

  session.stop();
});

test("keeps silence already accumulated across a recognizer restart and commits when that window ends", async () => {
  const timers = createFakeTimers();
  let calls = 0;
  const session = createLiveKitVoiceSession({
    turn: async () => {
      calls += 1;
      return { text: "ok", audioUrl: "/a" };
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });
  const hearing = createLiveCallHearing({
    now: timers.now,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    onTranscript: (utterance) => session.noteTranscript(utterance),
  });

  hearing.pushResults([{ 0: { transcript: "hey voxis the lamp is blue" } }]);
  timers.advance(900);
  hearing.finishSegment();
  timers.advance(1000);
  assert.equal(calls, 0);
  hearing.resumeListening();
  timers.advance(LIVE_CALL_ENDPOINT_SILENCE_MS - 901);
  assert.equal(calls, 0);
  timers.advance(1);
  await flushMicrotasks();
  assert.equal(calls, 1);

  session.stop();
});

test("accumulates three speech segments across natural pauses and recognizer restarts", async () => {
  const timers = createFakeTimers();
  const transcripts = [];
  const session = createLiveKitVoiceSession({
    turn: async ({ transcript }) => {
      transcripts.push(transcript);
      return { text: "Understood.", audioUrl: "/a" };
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });
  const hearing = createLiveCallHearing({
    now: timers.now,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    onTranscript: (utterance) => session.noteTranscript(utterance),
  });

  hearing.pushResults([{ 0: { transcript: "hey voxis I wanted to tell you something." }, isFinal: true }]);
  hearing.pushResults([{ 0: { transcript: "hey voxis I wanted to tell you something." }, isFinal: true }]);
  timers.advance(1500);
  hearing.finishSegment();
  hearing.resumeListening();

  hearing.pushResults([{ 0: { transcript: "It concerns the new vision system." }, isFinal: true }]);
  timers.advance(1500);
  hearing.finishSegment();
  hearing.resumeListening();

  hearing.pushResults([{ 0: { transcript: "And how it affects persona continuity." }, isFinal: true }]);
  timers.advance(LIVE_CALL_ENDPOINT_SILENCE_MS);
  await flushMicrotasks();

  assert.deepEqual(transcripts, [
    "I wanted to tell you something. It concerns the new vision system. And how it affects persona continuity.",
  ]);
  session.stop();
});

test("starts a new turn id after a completed conversational turn", async () => {
  const timers = createFakeTimers();
  const calls = [];
  const session = createLiveKitVoiceSession({
    turn: async (args) => {
      calls.push(args);
      return { text: `Reply to ${args.transcript}.`, audioUrl: "/a" };
    },
    policy: { wakePhrase: "" },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  session.noteTranscript({ text: "First topic", final: true, endpointed: true });
  timers.advance(0);
  await flushMicrotasks();
  session.notifyPlaybackEnded();
  session.noteTranscript({ text: "A separate question", final: true, endpointed: true });
  timers.advance(0);
  await flushMicrotasks();

  assert.equal(calls.length, 2);
  assert.notEqual(calls[0].turnId, calls[1].turnId);
  assert.deepEqual(calls[1].messages, [
    { role: "user", content: "First topic" },
    { role: "assistant", content: "Reply to First topic." },
  ]);
  session.stop();
});

test("accumulates multi-segment interjection while interrupted-turn recovery is pending", async () => {
  const timers = createFakeTimers();
  const calls = [];
  let interruptedTurnId;
  const session = createLiveKitVoiceSession({
    turn: async (args) => {
      calls.push(args);
      if (calls.length === 1) {
        interruptedTurnId = args.turnId;
        args.onTextDelta("The first point is delivered. The next point is");
        args.beginSpeaking();
        return { text: "The first point is delivered. The next point is", streamed: true };
      }
      return { text: "I understand.", streamed: true };
    },
    trackDelivery: true,
    policy: { wakePhrase: "" },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  session.noteTranscript({ text: "Explain the system", final: true, endpointed: true });
  timers.advance(0);
  await flushMicrotasks();
  session.noteSegmentDelivered({ turnId: interruptedTurnId, segmentId: "s0", text: "The first point is delivered." });
  session.noteSegmentAcknowledged({ turnId: interruptedTurnId, segmentId: "s0", text: "The first point is delivered." });

  session.noteSpeechStart({ utteranceId: 1 });
  session.notePartial("Wait, I have a question", { utteranceId: 1 });
  session.noteSegment({ text: "Wait, I have a question", utteranceId: 1, final: true });
  timers.advance(300);
  session.noteSpeechStart({ utteranceId: 2 });
  session.notePartial("about the first point", { utteranceId: 2 });
  session.noteSegment({ text: "about the first point", utteranceId: 2, final: true });
  timers.advance(500);
  await flushMicrotasks();

  assert.equal(calls[1].transcript, "Wait, I have a question about the first point");
  assert.equal(calls[1].previousInterruptedTurn.interjectionText, calls[1].transcript);
  assert.equal(calls[1].previousInterruptedTurn.interjectionFinal, true);
  assert.equal(calls[1].previousInterruptedTurn.status, "interrupted");
  assert.equal(calls[1].previousInterruptedTurn.committedText, "The first point is delivered.");
  assert.deepEqual(calls[1].messages.at(-1), {
    role: "assistant",
    content: "[Partial] The first point is delivered.",
  });
  session.stop();
});

test("holds the mic when the first streamed segment is ready and records one reply", async () => {
  const timers = createFakeTimers();
  const phases = [];
  const playback = [];
  let releaseTurn;
  const session = createLiveKitVoiceSession({
    turn: async ({ beginSpeaking }) => {
      assert.equal(beginSpeaking(), true);
      await new Promise((resolve) => {
        releaseTurn = resolve;
      });
      return { text: "Hello. There.", streamed: true, moodLabel: "calm" };
    },
    onPhase: (phase) => phases.push(phase),
    onPlayback: (event) => playback.push(event),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  session.noteTranscript({ text: "hey voxis hello", final: true, endpointed: true });
  timers.advance(0);
  await flushMicrotasks();
  assert.equal(session.getPhase(), "speaking");
  assert.equal(playback.length, 0);
  releaseTurn();
  await flushMicrotasks();
  assert.equal(playback.length, 1);
  assert.equal(playback[0].text, "Hello. There.");
  assert.equal(playback[0].audioUrl, "");
  assert.equal(session.getPhase(), "speaking");
  session.notifyPlaybackEnded();
  assert.equal(session.getPhase(), "listening");
  assert.deepEqual(phases.filter((phase) => phase === "speaking"), ["speaking"]);
  session.stop();
});

test("rejects beginSpeaking after the turn was interrupted", async () => {
  const timers = createFakeTimers();
  const playback = [];
  let beginSpeaking = null;
  const session = createLiveKitVoiceSession({
    turn: ({ beginSpeaking: startSpeaking }) => {
      beginSpeaking = startSpeaking;
      return new Promise(() => {});
    },
    onPlayback: (event) => playback.push(event),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  session.noteTranscript({ text: "hey voxis hello", final: true, endpointed: true });
  timers.advance(0);
  await flushMicrotasks();
  assert.equal(typeof beginSpeaking, "function");
  session.noteTranscript({ text: "hey voxis hello there friend", final: true, endpointed: true });
  assert.equal(beginSpeaking(), false);
  assert.equal(playback.length, 0);
  session.stop();
});

test("speech_start interrupts speaking and thinking, and a partial does not commit", async () => {
  const timers = createFakeTimers();
  const drafts = [];
  let interrupts = 0;
  let calls = 0;
  const transcripts = [];
  let releaseFirst = null;
  const first = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  const session = createLiveKitVoiceSession({
    turn: async ({ transcript }) => {
      calls += 1;
      transcripts.push(transcript);
      if (calls === 1) {
        return first;
      }
      return { text: "ok", audioUrl: "/a", streamed: true };
    },
    onDraft: ({ text }) => drafts.push(text),
    onInterrupt: () => {
      interrupts += 1;
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  assert.equal(session.noteSpeechStart(), false);

  session.noteLiveDraft("hello there");
  assert.equal(drafts.at(-1), "");
  session.noteLiveDraft("hey voxis open the door");
  assert.equal(drafts.at(-1), "open the door");
  timers.advance(5000);
  await flushMicrotasks();
  assert.equal(calls, 0);

  session.noteTranscript({ text: "hey voxis hello", final: true, endpointed: true });
  timers.advance(0);
  await flushMicrotasks();
  assert.equal(session.getPhase(), "thinking");
  assert.equal(calls, 1);

  assert.equal(session.noteSpeechStart(), true);
  assert.equal(interrupts, 1);
  assert.equal(session.getPhase(), "listening");

  session.noteLiveDraft("hey voxis what is the harbor plan");
  timers.advance(5000);
  await flushMicrotasks();
  assert.equal(calls, 1);
  assert.equal(drafts.at(-1), "what is the harbor plan");

  session.noteTranscript({
    text: "hey voxis what is the harbor plan",
    final: true,
    endpointed: true,
  });
  timers.advance(0);
  await flushMicrotasks();
  assert.equal(calls, 2);
  assert.equal(transcripts[1], "what is the harbor plan");
  assert.equal(session.getPhase(), "listening");

  releaseFirst({ text: "late", audioUrl: "/late" });
  await flushMicrotasks();
  assert.equal(session.getPhase(), "listening");
  assert.equal(transcripts.length, 2);

  session.stop();
});

test("speech_start during playback runs onInterrupt once", async () => {
  const timers = createFakeTimers();
  let interrupts = 0;
  const session = createLiveKitVoiceSession({
    turn: async () => ({ text: "reply", audioUrl: "/a" }),
    onInterrupt: () => {
      interrupts += 1;
    },
    policy: { wakePhrase: "" },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  assert.equal(session.getPhase(), "listening");
  assert.equal(session.noteSpeechStart(), false);
  session.noteTranscript({ text: "hello", final: true, endpointed: true });
  timers.advance(0);
  await flushMicrotasks();
  assert.equal(session.getPhase(), "speaking");
  assert.equal(session.noteSpeechStart(), true);
  assert.equal(interrupts, 1);
  assert.equal(session.getPhase(), "listening");
  assert.equal(session.noteSpeechStart(), false);
  session.stop();
});

test("appends speech segments across a short pause and submits one aggregated turn", async () => {
  const timers = createFakeTimers();
  const drafts = [];
  const transcripts = [];
  let calls = 0;
  const session = createLiveKitVoiceSession({
    turn: async ({ transcript }) => {
      calls += 1;
      transcripts.push(transcript);
      return { text: "ok", audioUrl: "/a" };
    },
    onDraft: ({ text }) => drafts.push(text),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  session.noteSpeechStart({ utteranceId: 1 });
  session.notePartial("hey voxis open the", { utteranceId: 1 });
  assert.equal(drafts.at(-1), "open the");
  session.noteSegment({ text: "hey voxis open the door", utteranceId: 1, final: true });
  assert.equal(drafts.at(-1), "open the door");
  timers.advance(400);
  await flushMicrotasks();
  assert.equal(calls, 0);

  session.noteSpeechStart({ utteranceId: 2 });
  assert.equal(drafts.at(-1), "open the door");
  session.notePartial("and the", { utteranceId: 2 });
  assert.equal(drafts.at(-1), "open the door and the");
  timers.advance(5000);
  await flushMicrotasks();
  assert.equal(calls, 0);

  session.noteSegment({ text: "and the lamp", utteranceId: 2, final: true });
  timers.advance(499);
  await flushMicrotasks();
  assert.equal(calls, 0);
  timers.advance(1);
  await flushMicrotasks();
  assert.equal(calls, 1);
  assert.equal(transcripts[0], "open the door and the lamp");

  session.stop();
});

test("keeps the first phrase when a pause already started a turn and speech resumes", async () => {
  const timers = createFakeTimers();
  const transcripts = [];
  let calls = 0;
  let releaseFirst = null;
  const first = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  const session = createLiveKitVoiceSession({
    turn: async ({ transcript }) => {
      calls += 1;
      transcripts.push(transcript);
      if (calls === 1) {
        return first;
      }
      return { text: "ok", audioUrl: "/a", streamed: true };
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  session.noteSegment({ text: "hey voxis open the door", utteranceId: 1, final: true });
  timers.advance(500);
  await flushMicrotasks();
  assert.equal(calls, 1);
  assert.equal(transcripts[0], "open the door");
  assert.equal(session.getPhase(), "thinking");

  assert.equal(session.noteSpeechStart({ utteranceId: 2 }), true);
  assert.equal(session.getPhase(), "listening");
  session.noteSegment({ text: "and the lamp", utteranceId: 2, final: true });
  timers.advance(499);
  await flushMicrotasks();
  assert.equal(calls, 1);
  timers.advance(1);
  await flushMicrotasks();
  assert.equal(calls, 2);
  assert.equal(transcripts[1], "open the door and the lamp");

  releaseFirst({ text: "late", audioUrl: "/late" });
  await flushMicrotasks();
  assert.equal(session.getPhase(), "listening");
  session.stop();
});

test("updates a segment in place for corrections and ignores a duplicate endpoint", async () => {
  const timers = createFakeTimers();
  const transcripts = [];
  const session = createLiveKitVoiceSession({
    turn: async ({ transcript }) => {
      transcripts.push(transcript);
      return { text: "ok", audioUrl: "/a" };
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  session.noteSpeechStart({ utteranceId: 1 });
  session.notePartial("hey voxis open the door", { utteranceId: 1 });
  session.noteSegment({ text: "hey voxis open the doors", utteranceId: 1, final: true });
  session.noteSegment({ text: "hey voxis open the doors", utteranceId: 1, final: true });
  timers.advance(500);
  await flushMicrotasks();
  assert.deepEqual(transcripts, ["open the doors"]);

  session.stop();
});

test("a late endpoint corrects its own phrase and keeps the newer one", async () => {
  const timers = createFakeTimers();
  const drafts = [];
  const transcripts = [];
  const session = createLiveKitVoiceSession({
    turn: async ({ transcript }) => {
      transcripts.push(transcript);
      return { text: "ok", audioUrl: "/a" };
    },
    onDraft: ({ text }) => drafts.push(text),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  session.noteSpeechStart({ utteranceId: 1 });
  session.notePartial("hey voxis open the", { utteranceId: 1 });
  session.noteSpeechStart({ utteranceId: 2 });
  session.notePartial("and the lamp", { utteranceId: 2 });
  session.noteSegment({ text: "hey voxis open the doors", utteranceId: 1, final: true });
  assert.equal(drafts.at(-1), "open the doors and the lamp");
  timers.advance(5000);
  await flushMicrotasks();
  assert.equal(transcripts.length, 0);

  session.noteSegment({ text: "and the lamp", utteranceId: 2, final: true });
  timers.advance(500);
  await flushMicrotasks();
  assert.deepEqual(transcripts, ["open the doors and the lamp"]);

  session.stop();
});

test("holding input and stopping clear the pending transcript", async () => {
  const timers = createFakeTimers();
  const transcripts = [];
  const session = createLiveKitVoiceSession({
    turn: async ({ transcript }) => {
      transcripts.push(transcript);
      return { text: "ok", audioUrl: "/a" };
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  session.noteSegment({ text: "hey voxis open the door", utteranceId: 1, final: true });
  session.holdInput();
  session.releaseInput();
  session.noteSegment({ text: "hey voxis just this", utteranceId: 2, final: true });
  timers.advance(500);
  await flushMicrotasks();
  assert.deepEqual(transcripts, ["just this"]);

  session.noteSegment({ text: "hey voxis again", utteranceId: 3, final: true });
  session.stop();
  timers.advance(5000);
  await flushMicrotasks();
  assert.deepEqual(transcripts, ["just this"]);
});

test("barge-in while the reply is playing starts a fresh line", async () => {
  const timers = createFakeTimers();
  const transcripts = [];
  const session = createLiveKitVoiceSession({
    turn: async ({ transcript }) => {
      transcripts.push(transcript);
      return { text: "ok", audioUrl: "/a" };
    },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  session.noteSegment({ text: "hey voxis what is the harbor plan", utteranceId: 1, final: true });
  timers.advance(500);
  await flushMicrotasks();
  assert.equal(session.getPhase(), "speaking");

  assert.equal(session.noteSpeechStart({ utteranceId: 2 }), true);
  session.noteSegment({ text: "stop now", utteranceId: 2, final: true, speechMs: 900 });
  timers.advance(500);
  await flushMicrotasks();
  assert.deepEqual(transcripts, ["what is the harbor plan", "stop now"]);

  session.stop();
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

test("a stale speech_start cannot interrupt an active assistant turn", async () => {
  const timers = createFakeTimers();
  let interrupts = 0;
  const session = createLiveKitVoiceSession({
    turn: async () => ({ text: "reply", audioUrl: "/a" }),
    onInterrupt: () => {
      interrupts += 1;
    },
    policy: { wakePhrase: "" },
    sessionId: "live-call",
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  session.noteTranscript({ text: "hello", final: true, endpointed: true });
  timers.advance(0);
  await flushMicrotasks();
  assert.equal(session.getPhase(), "speaking");

  session.setMuted(true);
  session.setMuted(false); // current epoch is now 2
  assert.equal(session.noteSpeechStart({ sessionId: "live-call", muteEpoch: 1 }), false);
  assert.equal(session.noteSpeechStart({ sessionId: "older-call", muteEpoch: 2 }), false);
  assert.equal(interrupts, 0, "a stale speech_start must not cancel the live reply");
  assert.equal(session.getPhase(), "speaking");

  assert.equal(session.noteSpeechStart({ sessionId: "live-call", muteEpoch: 2 }), true);
  assert.equal(interrupts, 1);
  assert.equal(session.getPhase(), "listening");
  session.stop();
});

test("an old-epoch endpoint cannot commit a turn after mute/unmute", async () => {
  const timers = createFakeTimers();
  const transcripts = [];
  const session = createLiveKitVoiceSession({
    turn: async ({ transcript }) => {
      transcripts.push(transcript);
      return { text: "ok", audioUrl: "/a" };
    },
    policy: { wakePhrase: "" },
    sessionId: "sess-1",
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  });

  session.noteSpeechStart({ utteranceId: 1, sessionId: "sess-1" });
  session.noteSegment({ text: "open the door", utteranceId: 1, final: true, sessionId: "sess-1" });

  assert.equal(session.setMuted(true), 1);
  assert.equal(session.setMuted(false), 2);

  // An endpoint from the pre-mute epoch is rejected before it can commit.
  session.noteSegment({
    text: "and the window",
    utteranceId: 2,
    final: true,
    sessionId: "sess-1",
    muteEpoch: 1,
  });
  timers.advance(600);
  await flushMicrotasks();

  assert.deepEqual(transcripts, ["open the door"]);
  session.stop();
});

test("two sessions do not share mute state or epochs", () => {
  const timers = createFakeTimers();
  const aStatuses = [];
  const bStatuses = [];
  const common = {
    policy: { wakePhrase: "" },
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    now: timers.now,
  };
  const a = createLiveKitVoiceSession({
    ...common,
    turn: async () => ({ text: "a", audioUrl: "/a" }),
    sessionId: "sess-a",
    onStatus: (event) => aStatuses.push(event),
  });
  const b = createLiveKitVoiceSession({
    ...common,
    turn: async () => ({ text: "b", audioUrl: "/b" }),
    sessionId: "sess-b",
    onStatus: (event) => bStatuses.push(event),
  });

  a.setMuted(true);
  assert.equal(a.setMuted(false), 2);
  assert.equal(b.setMuted(true), 1);
  assert.equal(a.getMuteState().muted, false);
  assert.equal(b.getMuteState().muted, true);

  // b rejects a's epoch and a's session, then accepts its own epoch.
  b.noteSpeechStart({ sessionId: "sess-b", muteEpoch: 2 });
  b.noteSpeechStart({ sessionId: "sess-a", muteEpoch: 1 });
  b.noteSpeechStart({ sessionId: "sess-b", muteEpoch: 1 });
  assert.equal(bStatuses.length, 2);
  assert.match(bStatuses[0].message, /stale mute epoch/);
  assert.match(bStatuses[1].message, /stale session/);

  // a's own epoch still works and b's mute never touched it.
  a.noteSpeechStart({ sessionId: "sess-a", muteEpoch: 2 });
  assert.equal(aStatuses.length, 0);
  assert.equal(a.getMuteState().muteEpoch, 2);

  a.stop();
  b.stop();
  timers.advance(1000);
});
