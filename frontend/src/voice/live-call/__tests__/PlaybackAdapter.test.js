import test from "node:test";
import assert from "node:assert/strict";

import { createLiveCallPlaybackAdapter } from "../PlaybackAdapter.js";

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

class MockAudio {
  constructor() {
    this._src = "";
    this._currentTime = 0;
    this.volume = 1;
    this.playbackRate = 1;
    this.muted = false;
    this.duration = 10;
    this.readyState = 0;
    this.preload = "";
    this.onended = null;
    this.onplaying = null;
    this.ontimeupdate = null;
    this.playCalls = 0;
    this.pauseCalls = 0;
    this.paused = true;
    this.failPlay = false;
    this.ended = false;
    this.hidden = false;
    this.isConnected = false;
    this.attributes = {};
    this.style = {};
    this.listeners = new Map();
  }
  get src() {
    return this._src;
  }
  set src(value) {
    this._src = String(value || "");
    this.readyState = 0;
    if (!this._src) return;
    const assigned = this._src;
    queueMicrotask(() => {
      if (this._src !== assigned) return;
      this.readyState = 4;
      this.emit("loadstart");
      this.emit("loadedmetadata");
      this.emit("canplay");
    });
  }
  get currentTime() {
    return this._currentTime;
  }
  set currentTime(value) {
    const previous = this._currentTime;
    this._currentTime = value;
    if (previous !== value) {
      const landed = value;
      queueMicrotask(() => {
        if (this._currentTime !== landed) return;
        this.emit("seeked");
      });
    }
  }
  getAttribute(name) {
    return name === "src" ? this._src : this.attributes[name] ?? null;
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  removeAttribute(name) {
    if (name === "src") {
      this._src = "";
    }
    delete this.attributes[name];
  }
  addEventListener(type, handler) {
    const list = this.listeners.get(type) || [];
    list.push(handler);
    this.listeners.set(type, list);
  }
  removeEventListener(type, handler) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(type, list.filter((entry) => entry !== handler));
  }
  emit(type) {
    for (const handler of [...(this.listeners.get(type) || [])]) {
      handler();
    }
  }
  load() {
    this.ended = false;
    this._currentTime = 0;
  }
  play() {
    this.playCalls += 1;
    if (this.failPlay) {
      return Promise.reject(new Error("play failed"));
    }
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.pauseCalls += 1;
    this.paused = true;
  }
}

function createPlaybackAdapter(overrides = {}) {
  const element = new MockAudio();
  let created = 0;
  const state = { ended: [], errors: [], audible: 0, element, created: () => created };
  const adapter = createLiveCallPlaybackAdapter({
    createAudioElement: () => {
      created += 1;
      return element;
    },
    getPlaybackRate: () => 1.25,
    onPlaybackEnded: () => state.ended.push(true),
    onPlaybackError: (error) => state.errors.push(error),
    onAudibleStart: () => {
      state.audible += 1;
    },
    scheduleRetry: (fn) => fn(),
    ...overrides,
  });
  return { adapter, state, element };
}

test("plays a call clip on the owned element and leaves any shared element alone", async () => {
  const shared = { src: "", playCalls: 0 };
  const { adapter, state, element } = createPlaybackAdapter({
    audioElement: () => shared,
    setAudioUrl: () => {
      throw new Error("call playback must not write the chat audio url");
    },
  });

  adapter.unlock();
  adapter.start("blob:clip");
  await flush();

  assert.equal(state.created(), 1);
  assert.equal(element.src, "blob:clip");
  assert.equal(element.playbackRate, 1.25);
  assert.equal(element.volume, 1);
  assert.equal(element.playCalls, 2);
  assert.equal(shared.src, "");
  assert.equal(shared.playCalls, 0);
  assert.equal(state.ended.length, 0);
  assert.equal(state.audible, 1);
});

test("unlocks the owned element during the call-start click", async () => {
  const { adapter, element, state } = createPlaybackAdapter();

  adapter.unlock();
  await flush();

  assert.equal(state.created(), 1);
  assert.equal(element.playCalls, 1);
  assert.equal(element.pauseCalls, 1);
  assert.match(element.src, /^data:audio\/wav/);
});

test("notifies the coordinator when the owned clip ends and stops notifying", async () => {
  const { adapter, element, state } = createPlaybackAdapter();

  adapter.start("/voice-audio/abc");
  await flush();
  element.onended();
  assert.equal(state.ended.length, 1);

  element.onended();
  assert.equal(state.ended.length, 1);
});

test("does not notify playback end when playback was interrupted", async () => {
  const { adapter, element, state } = createPlaybackAdapter();

  adapter.start("/voice-audio/abc");
  await flush();
  const ended = element.onended;
  adapter.interrupt();
  ended?.();
  adapter.endOfPlayback();
  assert.equal(state.ended.length, 0);
  assert.ok(element.pauseCalls >= 1);
});

test("plays sentence blobs in index order and drops the queue on barge-in", async () => {
  const { adapter, element, state } = createPlaybackAdapter();

  assert.equal(adapter.enqueueSegment({ url: "blob:second", turnId: "turn-a", index: 1 }), true);
  await flush();
  assert.equal(element.playCalls, 0);

  assert.equal(adapter.enqueueSegment({ url: "blob:first", turnId: "turn-a", index: 0 }), true);
  await flush();
  assert.equal(element.src, "blob:first");

  element.onended();
  await flush();
  assert.equal(element.src, "blob:second");
  assert.equal(state.ended.length, 0);

  adapter.completeTurn("turn-a");
  element.onended();
  assert.equal(state.ended.length, 1);

  adapter.interrupt();
  assert.equal(adapter.queuedCount(), 0);
  assert.equal(adapter.enqueueSegment({ url: "blob:late", turnId: "turn-a", index: 0 }), false);
  assert.equal(adapter.enqueueSegment({ url: "blob:next", turnId: "turn-b", index: 0 }), true);
  await flush();
  assert.equal(element.src, "blob:next");
});

test("plays a segment SFX at its timeline position exactly once", async () => {
  const effects = [];
  const delivered = [];
  const { adapter, element } = createPlaybackAdapter({
    onSfxEvent: (event) => effects.push(event),
    onSegmentDelivered: (segment) => delivered.push(segment),
  });

  adapter.enqueueSegment({
    url: "blob:with-sfx",
    turnId: "turn-sfx",
    segmentId: "turn-sfx:s0",
    index: 0,
    text: "A spoken line.",
    sfxTimeline: [{ tag: "giggle", position: "throughout", progress: 0.4 }],
  });
  await flush();
  assert.equal(effects.length, 0);

  element.currentTime = 3.9;
  element.ontimeupdate?.();
  assert.equal(effects.length, 0);
  element.currentTime = 4.1;
  element.ontimeupdate?.();
  element.ontimeupdate?.();
  assert.deepEqual(effects.map(({ tag }) => tag), ["giggle"]);

  element.onended();
  assert.equal(delivered.length, 1);
});

test("passes the owned audio element to live-call SFX so playback can pause speech", async () => {
  const effects = [];
  const { adapter, element } = createPlaybackAdapter({
    onSfxEvent: (event, segment, audio) => {
      effects.push({ event, segment, audio });
      audio.pause();
    },
  });

  adapter.enqueueSegment({
    url: "blob:with-pausing-sfx",
    turnId: "turn-sfx-pause",
    index: 0,
    text: "A spoken line.",
    sfxTimeline: [{
      tag: "burp",
      position: "inline",
      progress: 0.4,
      pauseBeforeMs: 400,
    }],
  });
  await flush();
  element.currentTime = 4.1;
  element.ontimeupdate?.();

  assert.equal(effects.length, 1);
  assert.equal(effects[0].event.pauseBeforeMs, 400);
  assert.equal(effects[0].segment.text, "A spoken line.");
  assert.equal(effects[0].audio, element);
  assert.equal(element.paused, true);
});

test("stops playback and drops a queued sentence on barge-in", async () => {
  const { adapter, element, state } = createPlaybackAdapter();

  adapter.enqueueSegment({ url: "blob:first", turnId: "turn-a", index: 0 });
  adapter.enqueueSegment({ url: "blob:second", turnId: "turn-a", index: 1 });
  await flush();
  assert.equal(adapter.isPlaying(), true);
  assert.equal(adapter.queuedCount(), 2);

  adapter.interrupt();
  assert.equal(adapter.isPlaying(), false);
  assert.equal(adapter.queuedCount(), 0);
  assert.ok(element.pauseCalls >= 1);
  assert.equal(state.ended.length, 0);
});

test("acknowledges only segments that reach playback end", async () => {
  const delivered = [];
  const { adapter, element } = createPlaybackAdapter({
    onSegmentDelivered: (segment) => delivered.push(segment),
  });
  adapter.enqueueSegment({ url: "blob:first", turnId: "turn-a", segmentId: "s0", index: 0, text: "First." });
  adapter.enqueueSegment({ url: "blob:second", turnId: "turn-a", segmentId: "s1", index: 1, text: "Second." });
  await flush();
  element.onended();
  await flush();
  adapter.interrupt();
  assert.deepEqual(delivered.map(({ index, text }) => ({ index, text })), [{ index: 0, text: "First." }]);
});

test("reports play failures and clears the phone playback token", async () => {
  const { adapter, element, state } = createPlaybackAdapter();
  element.failPlay = true;

  adapter.start("/voice-audio/abc");
  await flush();

  assert.equal(state.errors.length, 1);
  assert.equal(state.ended.length, 0);
  assert.equal(adapter.isPlaying(), false);
});

test("stops phone playback and pauses the owned element", async () => {
  const { adapter, element, state } = createPlaybackAdapter();

  adapter.start("/voice-audio/abc");
  await flush();
  adapter.stop();
  adapter.endOfPlayback();
  assert.ok(element.pauseCalls >= 1);
  assert.equal(state.ended.length, 0);
});

test("disposes the adapter so playback cannot start again", async () => {
  const { adapter, element } = createPlaybackAdapter();

  adapter.start("/voice-audio/abc");
  await flush();
  assert.equal(element.playCalls, 1);
  adapter.dispose();
  adapter.start("/voice-audio/later");
  await flush();
  assert.equal(element.playCalls, 1);
});

test("emits playback start, play, and end stages with the turn correlation id", async () => {
  const events = [];
  const { adapter } = createPlaybackAdapter({
    emitStage: (event) => events.push(event),
  });

  adapter.start("/voice-audio/abc", "turn-play-77");
  await flush();
  adapter.endOfPlayback("turn-play-77");

  assert.deepEqual(
    events.map((event) => ({ stage: event.stage, outcome: event.outcome, turnId: event.turnId })),
    [
      { stage: "playback.start", outcome: "success", turnId: "turn-play-77" },
      { stage: "playback.play", outcome: "success", turnId: "turn-play-77" },
      { stage: "playback.end", outcome: "success", turnId: "turn-play-77" },
    ],
  );
  for (const event of events) {
    assert.equal(typeof event.durationMs, "number");
  }
});

test("emits first audible playback once per turn", async () => {
  const events = [];
  const { adapter, element } = createPlaybackAdapter({
    emitStage: (event) => events.push(event),
  });

  adapter.start("/voice-audio/abc", "turn-audible-1");
  await flush();
  element.onplaying();
  element.onplaying();

  const audibleEvents = events.filter((event) => event.stage === "playback.audible");
  assert.equal(audibleEvents.length, 1);
  assert.equal(audibleEvents[0].turnId, "turn-audible-1");
  assert.equal(typeof audibleEvents[0].durationMs, "number");
  assert.equal(typeof audibleEvents[0].timestampMs, "number");
});

test("does not emit playback end stage when playback was interrupted", () => {
  const events = [];
  const { adapter } = createPlaybackAdapter({
    emitStage: (event) => events.push(event),
  });

  adapter.start("/voice-audio/abc", "turn-play-88");
  adapter.interrupt();
  adapter.endOfPlayback("turn-play-88");

  assert.equal(events.length, 1);
  assert.equal(events[0].stage, "playback.start");
});

test("plays the next reply after the first clip ended and ignores a leftover ended event", async () => {
  const { adapter, element, state } = createPlaybackAdapter();

  adapter.enqueueSegment({ url: "blob:first", turnId: "turn-a", index: 0 });
  adapter.completeTurn("turn-a");
  await flush();
  element.onended();
  assert.equal(state.ended.length, 1);
  assert.equal(adapter.isPlaying(), false);

  assert.equal(adapter.enqueueSegment({ url: "blob:second", turnId: "turn-b", index: 0 }), true);
  element.ended = true;
  element.currentTime = 1.2;
  element.onended?.();
  element.ended = false;
  element.currentTime = 0;
  assert.equal(state.ended.length, 1);
  assert.equal(adapter.isPlaying(), true);
  assert.equal(element.src, "blob:second");

  await flush();
  element.onended();
  adapter.completeTurn("turn-b");
  assert.equal(state.ended.length, 2);
  assert.equal(adapter.isPlaying(), false);
  assert.ok(element.playCalls >= 2);
});

test("releases the call when the element stays ended and never starts the next file", async () => {
  const { adapter, element, state } = createPlaybackAdapter();
  element.ended = true;
  element.currentTime = 0;
  const originalPlay = element.play.bind(element);
  element.play = () => {
    element.ended = true;
    element.currentTime = 0;
    return originalPlay();
  };
  element.load = () => {
    element.ended = true;
    element.currentTime = 0;
  };

  adapter.enqueueSegment({ url: "blob:stuck", turnId: "turn-b", index: 0 });
  adapter.completeTurn("turn-b");
  await flush();

  assert.equal(state.errors.length, 1);
  assert.equal(state.ended.length, 0);
  assert.equal(adapter.isPlaying(), false);
});

test("a missing ended event still releases the call after the clip duration", async () => {
  const pending = [];
  const { adapter, element, state } = createPlaybackAdapter({
    scheduleStall: (fn) => {
      const id = pending.length;
      pending.push(fn);
      return id;
    },
    clearStall: (id) => {
      pending[id] = null;
    },
  });
  element.duration = 1.5;

  adapter.enqueueSegment({ url: "blob:reply", turnId: "turn-b", index: 0 });
  adapter.completeTurn("turn-b");
  await flush();
  assert.equal(adapter.isPlaying(), true);
  assert.equal(state.ended.length, 0);

  const live = pending.filter((fn) => typeof fn === "function");
  assert.equal(live.length, 1);
  live[0]();
  assert.equal(state.ended.length, 1);
  assert.equal(adapter.isPlaying(), false);
});

test("plays a long reply for its full duration and only acknowledges its actual end", async () => {
  const pending = [];
  const delivered = [];
  const { adapter, element, state } = createPlaybackAdapter({
    requirePlaybackEvidence: true,
    getPlaybackRate: () => 1,
    onSegmentDelivered: (segment) => delivered.push(segment),
    scheduleStall: (fn, ms) => { pending.push({ fn, ms }); return pending.length - 1; },
    clearStall: (id) => { pending[id] = null; },
  });
  element.duration = 90;
  adapter.enqueueSegment({ url: "blob:long-reply", turnId: "long", index: 0, text: "Full reply." });
  adapter.completeTurn("long");
  await flush();
  const timer = pending.find((entry) => entry?.ms > 8000);
  assert.equal(timer.ms, 91000);
  assert.equal(adapter.isPlaying(), true);
  assert.deepEqual(delivered, []);
  element.currentTime = 90;
  element.onended();
  assert.equal(state.errors.length, 0);
  assert.equal(state.ended.length, 1);
  assert.equal(delivered.length, 1);
});

test("a watchdog rechecks playback that is still progressing", async () => {
  const pending = [];
  const { adapter, element, state } = createPlaybackAdapter({
    requirePlaybackEvidence: true,
    getPlaybackRate: () => 1,
    scheduleStall: (fn, ms) => { pending.push({ fn, ms }); return pending.length - 1; },
    clearStall: (id) => { pending[id] = null; },
  });
  element.duration = 60;
  adapter.start("blob:slow-reply", "slow");
  await flush();
  const timer = pending.find((entry) => entry?.ms === 61000);
  element.currentTime = 30;
  timer.fn();
  assert.equal(adapter.isPlaying(), true);
  assert.equal(state.errors.length, 0);
  assert.equal(pending.at(-1).ms, 31000);
  element.currentTime = 60;
  element.onended();
  assert.equal(state.ended.length, 1);
});

test("unknown-duration audio keeps playing while it makes progress", async () => {
  const pending = [];
  const { adapter, element, state } = createPlaybackAdapter({
    requirePlaybackEvidence: true,
    scheduleStall: (fn, ms) => { pending.push({ fn, ms }); return pending.length - 1; },
    clearStall: (id) => { pending[id] = null; },
  });
  element.duration = NaN;
  adapter.start("blob:unknown", "unknown");
  await flush();
  const timer = pending.find((entry) => entry?.ms === 45000);
  element.currentTime = 40;
  timer.fn();
  assert.equal(adapter.isPlaying(), true);
  assert.equal(state.errors.length, 0);
  assert.equal(pending.at(-1).ms, 45000);
  element.onended();
  assert.equal(state.ended.length, 1);
});

test("does not acknowledge a segment when playback completion cannot be verified", async () => {
  const pending = [];
  const delivered = [];
  const { adapter, element, state } = createPlaybackAdapter({
    requirePlaybackEvidence: true,
    onSegmentDelivered: (segment) => delivered.push(segment),
    scheduleStall: (fn) => { pending.push(fn); return pending.length - 1; },
    clearStall: (id) => { pending[id] = null; },
  });
  element.duration = 1;
  adapter.enqueueSegment({ url: "blob:reply", turnId: "turn-b", index: 0, text: "Hello." });
  adapter.completeTurn("turn-b");
  await flush();
  pending.find((fn) => typeof fn === "function")();
  assert.equal(state.errors.length, 1);
  assert.deepEqual(delivered, []);
  assert.equal(state.ended.length, 0);
});

test("mounts the call element in the document without the hidden attribute", async () => {
  const parent = {
    children: [],
    appendChild(node) {
      this.children.push(node);
      node.isConnected = true;
      return node;
    },
  };
  const { adapter, element } = createPlaybackAdapter({ mountTarget: parent });

  adapter.unlock();

  assert.equal(parent.children.length, 1);
  assert.equal(parent.children[0], element);
  assert.equal(element.hidden, false);
  assert.equal(element.attributes["data-voxis-call-audio"], "true");
  assert.equal(element.style.position, "fixed");
  assert.notEqual(element.style.display, "none");
});

test("keeps playback running when the injected stage emitter throws", () => {
  const { adapter } = createPlaybackAdapter({
    emitStage: () => {
      throw new Error("emitter boom");
    },
  });

  adapter.start("/voice-audio/abc", "turn-play-99");
  adapter.endOfPlayback("turn-play-99");
  assert.equal(typeof adapter.isPlaying(), "boolean");
});
