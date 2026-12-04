import assert from "node:assert/strict";
import test from "node:test";
import {
  collectTwoPartSpeech,
  collectTwoSentenceSpeech,
} from "../speechPlaybackQueue.js";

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

test("collectTwoSentenceSpeech groups non-Fish playback into sentence pairs", () => {
  assert.deepEqual(
    collectTwoSentenceSpeech("First sentence. Second sentence. Third sentence. Fourth sentence."),
    ["First sentence. Second sentence.", "Third sentence. Fourth sentence."],
  );
});

test("collectTwoSentenceSpeech holds a trailing stream sentence until it has a pair", () => {
  const text = "First sentence. Second sentence. Third sentence.";

  assert.deepEqual(collectTwoSentenceSpeech(text, { includeTrailing: false }), [
    "First sentence. Second sentence.",
  ]);
  assert.deepEqual(collectTwoSentenceSpeech(text), [
    "First sentence. Second sentence.",
    "Third sentence.",
  ]);
});
