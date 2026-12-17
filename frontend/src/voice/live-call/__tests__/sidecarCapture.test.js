import test from "node:test";
import assert from "node:assert/strict";

import {
  SIDECAR_WS_URL,
  createSidecarCaptureAdapter,
  liveCallUsesSidecar,
  pcm16ToWav,
  routeSidecarMessage,
} from "../sidecarCapture.js";

test("browser recognition stays the default capture path", () => {
  assert.equal(liveCallUsesSidecar({}), false);
  assert.equal(liveCallUsesSidecar({ VITE_LIVE_CALL_SIDECAR: "" }), false);
  assert.equal(liveCallUsesSidecar({ VITE_LIVE_CALL_SIDECAR: "false" }), false);
  assert.equal(liveCallUsesSidecar({ VITE_LIVE_CALL_SIDECAR: "0" }), false);
  assert.equal(liveCallUsesSidecar({ VITE_LIVE_CALL_SIDECAR: "true" }), true);
  assert.equal(liveCallUsesSidecar({ VITE_LIVE_CALL_SIDECAR: "1" }), true);
  assert.equal(liveCallUsesSidecar({ VITE_LIVE_CALL_SIDECAR: "on" }), true);
});

test("routes sidecar speech_start, partial, and endpoint text", () => {
  const seen = [];
  routeSidecarMessage(JSON.stringify({ event: "ready" }), {
    onReady: () => seen.push("ready"),
  });
  routeSidecarMessage(JSON.stringify({ event: "speech_start", audioMs: 64 }), {
    onSpeechStart: (event) => seen.push(event.audioMs),
  });
  routeSidecarMessage(JSON.stringify({ event: "partial", text: "hey voxis open" }), {
    onPartial: (event) => seen.push(event.text),
  });
  routeSidecarMessage(JSON.stringify({ event: "endpoint", text: "hey voxis open the door" }), {
    onEndpoint: (event) => seen.push(event.text),
  });
  routeSidecarMessage("not json", { onError: () => seen.push("bad") });
  routeSidecarMessage(new ArrayBuffer(4), { onSpeechStart: () => seen.push("binary") });
  assert.deepEqual(seen, ["ready", 64, "hey voxis open", "hey voxis open the door"]);
});

test("sends microphone pcm only after the sidecar socket is open", async () => {
  const sent = [];
  const seen = [];
  let socket = null;
  let stopped = false;
  const capture = createSidecarCaptureAdapter({
    active: () => true,
    createSocket(url) {
      assert.equal(url, SIDECAR_WS_URL);
      socket = {
        readyState: 1,
        bufferedAmount: 0,
        binaryType: "",
        send(frame) {
          sent.push(frame);
        },
        close() {
          this.onclose?.();
        },
      };
      return socket;
    },
    openMicrophone: async ({ onPcm }) => {
      onPcm(Uint8Array.from([1, 2]).buffer);
      return { stop() { stopped = true; } };
    },
    onSpeechStart: () => seen.push("speech_start"),
    onEndpoint: (event) => seen.push(event.text),
  });

  await capture.start();
  assert.equal(sent.length, 1);
  socket.onmessage({ data: JSON.stringify({ event: "speech_start" }) });
  socket.onmessage({ data: JSON.stringify({ event: "endpoint", text: "hey voxis hello" }) });
  assert.deepEqual(seen, ["speech_start", "hey voxis hello"]);

  capture.hold();
  assert.equal(stopped, false);
  capture.stop();
  assert.equal(stopped, true);
});

test("endpoint wav is the pcm captured after speech_start", async () => {
  let push = null;
  let socket = null;
  let wav = null;
  const capture = createSidecarCaptureAdapter({
    active: () => true,
    createSocket() {
      socket = {
        readyState: 1,
        bufferedAmount: 0,
        binaryType: "",
        send() {},
        close() {},
      };
      return socket;
    },
    openMicrophone: async ({ onPcm }) => {
      push = onPcm;
      return { stop() {} };
    },
    onEndpoint: (event) => {
      wav = event.wav;
    },
  });

  await capture.start();
  push(Uint8Array.from([9, 9]).buffer);
  socket.onmessage({ data: JSON.stringify({ event: "speech_start", utteranceId: 4 }) });
  push(Uint8Array.from([1, 0, 2, 0]).buffer);
  socket.onmessage({ data: JSON.stringify({ event: "endpoint", text: "hey boxes", utteranceId: 4 }) });
  capture.stop();

  assert.equal(wav instanceof ArrayBuffer, true);
  assert.equal(wav.byteLength, 48);
  const header = Buffer.from(wav).subarray(0, 4).toString("ascii");
  assert.equal(header, "RIFF");
  const samples = Buffer.from(wav).subarray(44);
  assert.deepEqual([...samples], [1, 0, 2, 0]);
  const direct = pcm16ToWav([Uint8Array.from([1, 0])]);
  assert.equal(direct.byteLength, 46);
});

test("a sidecar that never opens reports one error and does not open the microphone", async () => {
  const errors = [];
  let opened = false;
  let socket = null;
  const capture = createSidecarCaptureAdapter({
    active: () => true,
    onError: (error) => errors.push(error.message),
    createSocket() {
      socket = {
        readyState: 0,
        bufferedAmount: 0,
        binaryType: "",
        send() {},
        close() {
          this.onclose?.();
        },
      };
      queueMicrotask(() => socket.onerror?.());
      return socket;
    },
    openMicrophone: async () => {
      opened = true;
      return { stop() {} };
    },
  });

  await capture.start();
  assert.equal(opened, false);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /not running/);
});

function createCaptureHarness({ sessionId = "sess-main" } = {}) {
  const sent = [];
  const muteEvents = [];
  const starts = [];
  const partials = [];
  const endpoints = [];
  const statuses = [];
  let push = null;
  let socket = null;
  const capture = createSidecarCaptureAdapter({
    active: () => true,
    sessionId,
    onMute: (event) => muteEvents.push(event),
    onStatus: (event) => statuses.push(event),
    onSpeechStart: (event) => starts.push(event),
    onPartial: (event) => partials.push(event),
    onEndpoint: (event) => endpoints.push(event),
    createSocket() {
      socket = {
        readyState: 1,
        bufferedAmount: 0,
        binaryType: "",
        send(frame) { sent.push(frame); },
        close() {},
      };
      return socket;
    },
    openMicrophone: async ({ onPcm }) => {
      push = onPcm;
      return { stop() {} };
    },
  });
  return { capture, sent, muteEvents, starts, partials, endpoints, statuses, get push() { return push; }, get socket() { return socket; } };
}

test("mute and unmute send one control contract and gate binary pcm", async () => {
  const harness = createCaptureHarness();
  const { capture, sent } = harness;
  await capture.start();

  harness.push(Uint8Array.from([1, 1]).buffer);
  assert.equal(sent.length, 1);
  assert.equal(typeof sent[0], "object", "pcm frames stay binary");

  const mutedEpoch = capture.setMuted(true);
  const muteControl = JSON.parse(sent.at(-1));
  assert.deepEqual(muteControl, {
    event: "reset",
    type: "mute",
    muted: true,
    muteEpoch: mutedEpoch,
    sessionId: "sess-main",
  });
  assert.equal(harness.muteEvents.at(-1).muted, true);

  const beforeSuppressed = sent.length;
  harness.push(Uint8Array.from([2, 2]).buffer);
  harness.push(Uint8Array.from([3, 3]).buffer);
  assert.equal(sent.length, beforeSuppressed, "no binary pcm while muted");

  const unmutedEpoch = capture.setMuted(false);
  const unmuteControl = JSON.parse(sent.at(-1));
  assert.deepEqual(unmuteControl, {
    event: "reset",
    type: "mute",
    muted: false,
    muteEpoch: unmutedEpoch,
    sessionId: "sess-main",
  });
  assert.notEqual(unmutedEpoch, mutedEpoch, "epoch advances across a mute boundary");
  assert.equal(harness.muteEvents.at(-1).muted, false);

  harness.push(Uint8Array.from([4, 4]).buffer);
  assert.equal(sent.length, beforeSuppressed + 2, "pcm resumes after unmute");
  capture.stop();
});

test("the receiver applies the same { muted } control contract and resets pcm", async () => {
  const harness = createCaptureHarness();
  const { capture } = harness;
  await capture.start();

  harness.socket.onmessage({ data: JSON.stringify({ type: "mute", muted: true, muteEpoch: 4, sessionId: "sess-main" }) });
  assert.equal(capture.getMuteState().muted, true);
  assert.equal(capture.getMuteState().muteEpoch, 4);
  const before = harness.sent.length;
  harness.push(Uint8Array.from([5, 5]).buffer);
  assert.equal(harness.sent.length, before, "receiver-side mute also suppresses pcm");

  harness.socket.onmessage({ data: JSON.stringify({ type: "mute", muted: false, muteEpoch: 5, sessionId: "sess-main" }) });
  assert.equal(capture.getMuteState().muted, false);
  harness.push(Uint8Array.from([6, 6]).buffer);
  assert.equal(harness.sent.length, before + 1, "receiver-side unmute resumes pcm");
  capture.stop();
});

test("routeSidecarMessage keeps an event's origin session and epoch", () => {
  const seen = [];
  // Same session, but the event carries an older epoch: the epoch must be
  // preserved (not overwritten with the socket's current epoch of 9).
  routeSidecarMessage(
    JSON.stringify({ event: "partial", text: "old words", sessionId: "current-session", muteEpoch: 1 }),
    { onPartial: (event) => seen.push(event) },
    { sessionId: "current-session", currentMuteEpoch: 9 },
  );
  assert.equal(seen.length, 1);
  assert.equal(seen[0].sessionId, "current-session");
  assert.equal(seen[0].muteEpoch, 1, "origin epoch is not overwritten");

  // A stale-session event is dropped rather than relabeled current.
  routeSidecarMessage(
    JSON.stringify({ event: "endpoint", text: "late", sessionId: "old-session", muteEpoch: 2 }),
    { onEndpoint: () => seen.push("endpoint") },
    { sessionId: "current-session", currentMuteEpoch: 9 },
  );
  assert.equal(seen.length, 1, "foreign session event is rejected at the boundary");

  // Missing metadata is filled from the socket that actually received it.
  routeSidecarMessage(
    JSON.stringify({ event: "speech_start" }),
    { onSpeechStart: (event) => seen.push(event) },
    { sessionId: "current-session", currentMuteEpoch: 9 },
  );
  assert.equal(seen[1].sessionId, "current-session");
  assert.equal(seen[1].muteEpoch, 9);
});

test("the adapter drops another session's events and preserves a stale epoch", async () => {
  const harness = createCaptureHarness({ sessionId: "sess-now" });
  const { capture } = harness;
  await capture.start();

  harness.socket.onmessage({
    data: JSON.stringify({ event: "endpoint", text: "wrong call", sessionId: "sess-before" }),
  });
  assert.equal(harness.endpoints.length, 0, "foreign session endpoint is dropped");

  capture.setMuted(true);
  capture.setMuted(false);
  harness.socket.onmessage({
    data: JSON.stringify({ event: "partial", text: "stale", sessionId: "sess-now", muteEpoch: 1 }),
  });
  assert.equal(harness.partials.length, 1);
  assert.equal(harness.partials[0].muteEpoch, 1, "a stale epoch stays stale for the coordinator to reject");
  capture.stop();
});
