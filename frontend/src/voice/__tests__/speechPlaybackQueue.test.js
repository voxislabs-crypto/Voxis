import assert from "node:assert/strict";
import test from "node:test";
import {
  collectFishSpeechPieces,
  collectSpeechChunks,
  collectTwoSentenceSpeech,
  FISH_SPEECH_CHAR_BUDGET,
} from "../speechPlaybackQueue.js";

test("collectFishSpeechPieces keeps short replies as a single chunk", () => {
  assert.deepEqual(collectFishSpeechPieces("Hello there."), ["Hello there."]);
});

test("collectFishSpeechPieces speaks a long reply as ordered pieces within the Fish budget", () => {
  const text = "This is a full sentence about the same topic. ".repeat(30).trim();
  const pieces = collectFishSpeechPieces(text);

  assert.ok(pieces.length > 2);
  assert.equal(pieces.join(" "), collectSpeechChunks(text).join(" "));
  assert.equal(pieces.join(" "), text);
  for (const piece of pieces) {
    assert.ok(piece.length <= FISH_SPEECH_CHAR_BUDGET);
    assert.match(piece, /topic\.$/);
  }
  assert.equal(FISH_SPEECH_CHAR_BUDGET, 480);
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
