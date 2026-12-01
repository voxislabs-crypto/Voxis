import test from "node:test";
import assert from "node:assert/strict";

import {
  SIDECAR_WS_URL,
  createSidecarCaptureAdapter,
  liveCallUsesSidecar,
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
