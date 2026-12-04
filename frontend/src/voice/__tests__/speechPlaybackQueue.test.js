import assert from "node:assert/strict";
import test from "node:test";
import { collectTwoPartSpeech } from "../speechPlaybackQueue.js";

test("collectTwoPartSpeech keeps short replies as a single chunk", () => {
  assert.deepEqual(collectTwoPartSpeech("Hello there."), ["Hello there."]);
});

test("collectTwoPartSpeech balances long replies into two ordered chunks", () => {
  const text = "This is a full sentence about the same topic. ".repeat(20).trim();
  const chunks = collectTwoPartSpeech(text);

  assert.equal(chunks.length, 2);
  assert.equal(chunks.join(" "), text);
  assert.ok(Math.abs(chunks[0].length - chunks[1].length) <= 220);
});
