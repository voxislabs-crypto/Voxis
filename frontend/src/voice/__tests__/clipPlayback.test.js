import test from "node:test";
import assert from "node:assert/strict";

import { beginClipPlayback } from "../clipPlayback.js";

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createAudio({ currentTime = 0, duration = 8, freezeCurrentTime = false } = {}) {
  const listeners = new Map();
  let time = currentTime;
  const audio = {
    src: "",
    muted: true,
    volume: 0,
    duration,
    playbackRate: 1,
    preload: "",
    paused: true,
    ended: false,
    seeking: false,
    playCalls: 0,
    playError: null,
    get currentTime() {
      return time;
    },
    freezeCurrentTime,
    set currentTime(value) {
      if (audio.freezeCurrentTime) return;
      const previous = time;
      time = Number(value);
      if (!Number.isFinite(previous) || Math.abs(previous - time) < 0.0001) return;
      const landed = time;
      queueMicrotask(() => {
        if (Math.abs(time - landed) > 0.0001) return;
        audio.emit("seeked");
      });
    },
    pause() {
      this.paused = true;
    },
    load() {
      this.ended = false;
      this.loadCalls = (this.loadCalls || 0) + 1;
      // The opener calls load() once to drop the previous file. A later load
      // is the rewind retry and is what releases a stuck playhead.
      if (this.freezeCurrentTime && this.loadCalls > 1) {
        this.freezeCurrentTime = false;
        time = 0;
        queueMicrotask(() => this.emit("loadedmetadata"));
      }
    },
    removeAttribute(name) {
      if (name === "src") this.src = "";
    },
    getAttribute(name) {
      return name === "src" ? this.src : null;
    },
    addEventListener(type, handler) {
      const list = listeners.get(type) || [];
      list.push(handler);
      listeners.set(type, list);
    },
    removeEventListener(type, handler) {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter((entry) => entry !== handler));
    },
    emit(type) {
      for (const handler of [...(listeners.get(type) || [])]) handler();
    },
    play() {
      this.playCalls += 1;
      if (this.playError) {
        const error = this.playError;
        this.playError = null;
        return Promise.reject(error);
      }
      this.paused = false;
      return Promise.resolve();
    },
  };
  return audio;
}

function ready(audio) {
  audio.emit("loadstart");
  audio.emit("loadedmetadata");
  audio.emit("canplay");
}

test("a canplay from the previous clip does not start the new one", async () => {
  const audio = createAudio();
  let started = 0;
  const cancel = beginClipPlayback(audio, "blob:next", {
    onResolved: () => {
      started += 1;
    },
  });

  audio.emit("canplay");
  audio.emit("loadstart");
  audio.emit("canplay");
  assert.equal(audio.playCalls, 0);
  assert.equal(started, 0);

  audio.emit("loadedmetadata");
  audio.emit("canplay");
  assert.equal(audio.playCalls, 1);
  assert.equal(audio.muted, false);
  assert.equal(audio.volume, 0);
  assert.equal(started, 0);
  await flush();
  assert.equal(audio.playCalls, 1);
  assert.equal(audio.currentTime, 0);
  assert.equal(audio.muted, false);
  assert.equal(audio.volume, 1);
  assert.equal(started, 1);
  cancel();
});

test("play waits until a mid-clip playhead has seeked back to 0", async () => {
  const audio = createAudio({ currentTime: 6.79, duration: 8.33 });
  let started = 0;
  beginClipPlayback(audio, "blob:late", {
    onResolved: () => {
      started += 1;
    },
  });

  ready(audio);
  assert.equal(audio.playCalls, 0);
  assert.equal(audio.currentTime, 0);
  assert.equal(started, 0);

  await flush();
  assert.equal(audio.playCalls, 1);
  assert.equal(audio.currentTime, 0);
  assert.equal(audio.muted, false);
  assert.equal(started, 1);
});

test("a replaced clip does not play and a rejected play does not count as started", async () => {
  const audio = createAudio();
  let started = 0;
  let rejected = 0;
  let current = true;
  beginClipPlayback(audio, "blob:old", {
    isCurrent: () => current,
    onResolved: () => {
      started += 1;
    },
    onRejected: () => {
      rejected += 1;
    },
  });
  current = false;
  ready(audio);
  assert.equal(audio.playCalls, 0);

  audio.playError = Object.assign(new Error("blocked"), { name: "NotAllowedError" });
  beginClipPlayback(audio, "blob:blocked", {
    onResolved: () => {
      started += 1;
    },
    onRejected: () => {
      rejected += 1;
    },
  });
  ready(audio);
  await flush();
  assert.equal(started, 0);
  assert.equal(rejected, 1);
  assert.equal(audio.playCalls, 1);
});

test("an ignored rewind reloads instead of starting from the middle", async () => {
  const audio = createAudio({ currentTime: 5, duration: 10, freezeCurrentTime: true });
  let started = 0;
  let rejected = 0;
  beginClipPlayback(audio, "blob:stuck", {
    onResolved: () => {
      started += 1;
    },
    onRejected: () => {
      rejected += 1;
    },
  });

  ready(audio);
  assert.equal(audio.playCalls, 0);
  assert.equal(started, 0);
  await flush();
  await flush();
  assert.equal(audio.currentTime, 0);
  assert.equal(rejected, 0);
  assert.equal(started, 1);
  assert.equal(audio.volume, 1);
});

test("a replaced start does not reveal the clip that now owns the element", async () => {
  const audio = createAudio();
  const releases = [];
  audio.play = () => {
    audio.playCalls += 1;
    audio.paused = false;
    return new Promise((resolve) => {
      releases.push(resolve);
    });
  };

  const cancelOld = beginClipPlayback(audio, "blob:old", {});
  ready(audio);
  assert.equal(audio.playCalls, 1);
  cancelOld();

  beginClipPlayback(audio, "blob:new", {});
  ready(audio);
  assert.equal(audio.playCalls, 2);
  assert.equal(audio.__voxisPriming, true);
  assert.equal(audio.volume, 0);

  releases[0]();
  await flush();
  assert.equal(audio.__voxisPriming, true);
  assert.equal(audio.volume, 0);

  releases[1]();
  await flush();
});

test("an aborted play is retried once on the same clip", async () => {
  const audio = createAudio();
  audio.playError = Object.assign(new Error("interrupted"), { name: "AbortError" });
  let started = 0;
  beginClipPlayback(audio, "blob:retry", {
    playbackRate: 1.25,
    onResolved: () => {
      started += 1;
    },
  });
  ready(audio);
  await flush();
  assert.equal(audio.playCalls, 2);
  assert.equal(audio.playbackRate, 1.25);
  assert.equal(started, 1);
});
