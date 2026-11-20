import test from "node:test";
import assert from "node:assert/strict";

import { createLiveCallPlaybackAdapter } from "../PlaybackAdapter.js";

class MockAudioElement {
  constructor() {
    this.src = "";
    this.muted = false;
    this.volume = 1;
    this.playbackRate = 1;
    this.paused = true;
    this.playCalls = 0;
    this.pauseCalls = 0;
    this.playShouldFail = false;
  }
  play() {
    this.playCalls += 1;
    if (this.playShouldFail) {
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

function installAudioMock() {
  globalThis.HTMLAudioElement = MockAudioElement;
}

function createPlaybackAdapter(overrides = {}) {
  const state = { urls: [], ended: [], errors: [] };
  const adapter = createLiveCallPlaybackAdapter({
    audioElement: () => audioElement,
    setAudioUrl: (url) => state.urls.push(url),
    getPlaybackRate: () => 1.25,
    onPlaybackEnded: () => state.ended.push(true),
    onPlaybackError: (error) => state.errors.push(error),
    scheduleFrame: (fn) => fn(),
    ...overrides,
  });
  const audioElement = new MockAudioElement();
  return { adapter, audioElement, state };
}

test("starts phone playback through the injected shared audio element and hands off the audio URL", () => {
  installAudioMock();
  const { adapter, audioElement, state } = createPlaybackAdapter();

  adapter.start("/voice-audio/abc");

  assert.deepEqual(state.urls, ["/voice-audio/abc"]);
  assert.equal(audioElement.src, "/voice-audio/abc");
  assert.equal(audioElement.muted, false);
  assert.equal(audioElement.volume, 1);
  assert.equal(audioElement.playbackRate, 1.25);
  assert.equal(audioElement.playCalls, 1);
  assert.equal(state.ended.length, 0);
});

test("notifies the coordinator when phone playback ends and stops notifying", () => {
  installAudioMock();
  const { adapter, state } = createPlaybackAdapter();

  adapter.start("/voice-audio/abc");
  adapter.endOfPlayback();
  assert.equal(state.ended.length, 1);

  adapter.endOfPlayback();
  assert.equal(state.ended.length, 1);
});

test("does not notify playback end when playback was interrupted", () => {
  installAudioMock();
  const { adapter, state } = createPlaybackAdapter();

  adapter.start("/voice-audio/abc");
  adapter.interrupt();
  adapter.endOfPlayback();
  assert.equal(state.ended.length, 0);
});

test("reports play failures and clears the phone playback token", async () => {
  installAudioMock();
  const { adapter, audioElement, state } = createPlaybackAdapter();

  audioElement.playShouldFail = true;
  adapter.start("/voice-audio/abc");
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(state.errors.length, 1);
  assert.equal(state.ended.length, 0);
});

test("stops phone playback and pauses the shared element", () => {
  installAudioMock();
  const { adapter, audioElement, state } = createPlaybackAdapter();

  adapter.start("/voice-audio/abc");
  adapter.stop();
  assert.equal(audioElement.pauseCalls, 1);
  adapter.endOfPlayback();
  assert.equal(state.ended.length, 0);
});

test("disposes the adapter so playback cannot start again", () => {
  installAudioMock();
  const { adapter, audioElement } = createPlaybackAdapter();

  adapter.start("/voice-audio/abc");
  adapter.dispose();
  adapter.start("/voice-audio/abc");
  assert.equal(audioElement.playCalls, 1);
});
