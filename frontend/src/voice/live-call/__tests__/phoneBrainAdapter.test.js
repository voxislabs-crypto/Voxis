import test from "node:test";
import assert from "node:assert/strict";
import { createPhoneBrainAdapter } from "../phoneBrainAdapter.js";

const response = (payload, ok = true) => ({
  ok,
  json: async () => payload,
  blob: async () => new Blob(["audio"]),
});

test("posts transcript and messages, returns payload when no audio is present", async () => {
  const calls = [];
  const onUserTurnCalls = [];
  const adapter = createPhoneBrainAdapter({
    authFetch: async (...args) => {
      calls.push(args);
      return response({ reply: "Hello." });
    },
    getPersonalityId: () => "persona-1",
    onUserTurn: (turn) => onUserTurnCalls.push(turn),
  });

  const result = await adapter({ transcript: "  Hi there  ", messages: [{ role: "user", content: "Hi" }] });

  assert.equal(result.reply, "Hello.");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "/voice-turn");
  assert.deepEqual(JSON.parse(calls[0][1].body), {
    personalityId: "persona-1",
    transcript: "  Hi there  ",
    messages: [{ role: "user", content: "Hi" }],
  });
  assert.deepEqual(onUserTurnCalls, [{ personalityId: "persona-1", userText: "Hi there" }]);
});

test("retrieves audio and converts it to an object URL", async () => {
  const calls = [];
  const originalCreateObjectURL = URL.createObjectURL;
  URL.createObjectURL = () => "blob:test-audio";
  try {
    const adapter = createPhoneBrainAdapter({
      authFetch: async (url) => {
        calls.push(url);
        return url === "/voice-turn" ? response({ audioUrl: "/voice-audio/clip" }) : response({}, true);
      },
    });

    const result = await adapter({ transcript: "Speak" });
    assert.deepEqual(calls, ["/voice-turn", "/voice-audio/clip"]);
    assert.equal(result.audioUrl, "blob:test-audio");
  } finally {
    URL.createObjectURL = originalCreateObjectURL;
  }
});

test("throws the server error when the brain endpoint fails", async () => {
  const adapter = createPhoneBrainAdapter({
    authFetch: async () => response({ error: "Brain unavailable" }, false),
  });
  await assert.rejects(adapter({ transcript: "Hello" }), /Brain unavailable/);
});

test("throws when audio retrieval fails", async () => {
  const adapter = createPhoneBrainAdapter({
    authFetch: async (url) => url === "/voice-turn"
      ? response({ audioUrl: "/voice-audio/clip" })
      : response({}, false),
  });
  await assert.rejects(adapter({ transcript: "Hello" }), /Voice audio could not be retrieved/);
});

test("requires an authenticated-fetch function", () => {
  assert.throws(() => createPhoneBrainAdapter({}), /requires authFetch/);
});
