import test from "node:test";
import assert from "node:assert/strict";

import { bytesToBase64, chooseUtteranceTranscript, transcribeLiveUtterance } from "../fishUtteranceTranscript.js";

test("posts the utterance wav and prefers the Fish transcript", async () => {
  const wav = new Uint8Array(48);
  let seen = null;
  const text = await transcribeLiveUtterance({
    wav: wav.buffer,
    fallbackText: "hey boxes",
    authFetch: async (url, init) => {
      seen = { url, init };
      return { ok: true, json: async () => ({ text: "Hey Voxis this is Ara" }) };
    },
  });
  assert.equal(text, "Hey Voxis this is Ara");
  assert.equal(seen.url, "/stt/transcribe");
  const parsed = JSON.parse(seen.init.body);
  assert.equal(parsed.mimeType, "audio/wav");
  assert.equal(parsed.language, "en");
  assert.equal(parsed.audioBase64, bytesToBase64(wav));
});

test("keeps the sidecar line when Fish drops the wake phrase", () => {
  assert.equal(
    chooseUtteranceTranscript("Hey, Voxes. This is Ara.", "hey boxes open the door"),
    "hey boxes open the door",
  );
  assert.equal(
    chooseUtteranceTranscript("Hey Voxis open the door", "hey boxes open the door"),
    "Hey Voxis open the door",
  );
});

test("keeps the sidecar text when Fish is unreachable", async () => {
  const wav = new Uint8Array(48);
  const text = await transcribeLiveUtterance({
    wav: wav.buffer,
    fallbackText: "hey aura",
    authFetch: async () => {
      throw new Error("down");
    },
  });
  assert.equal(text, "hey aura");
});
