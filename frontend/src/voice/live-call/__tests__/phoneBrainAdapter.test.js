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
    stream: true,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  assert.deepEqual(onUserTurnCalls, [{ personalityId: "persona-1", userText: "Hi there" }]);
});

test("includes current retained vision frames in the live voice turn request", async () => {
  const calls = [];
  const frame = "data:image/jpeg;base64,AAAA";
  const adapter = createPhoneBrainAdapter({
    authFetch: async (...args) => {
      calls.push(args);
      return response({ reply: "You are at home." });
    },
    getPersonalityId: () => 42,
    getVisionFrames: () => [frame],
  });

  await adapter({ transcript: "Where am I?", messages: [] });

  assert.deepEqual(JSON.parse(calls[0][1].body), {
    personalityId: 42,
    transcript: "Where am I?",
    messages: [],
    stream: true,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    visionFrames: [frame],
  });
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

test("sends playback acknowledgements in order before the next voice turn", async () => {
  const calls = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const adapter = createPhoneBrainAdapter({
    deliveryTracking: true,
    authFetch: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      if (url === "/voice-turn/delivery" && calls.length === 1) await gate;
      return response({ text: "Next." });
    },
  });
  const first = adapter.acknowledgeSegment({ turnId: "previous", index: 0 });
  const second = adapter.acknowledgeSegment({ turnId: "previous", index: 1 });
  const next = adapter({ transcript: "Next", messages: [], turnId: "next" });
  await Promise.resolve();
  assert.equal(calls.length, 1);
  release();
  await Promise.all([first, second, next]);
  assert.deepEqual(calls.map((call) => call.url), [
    "/voice-turn/delivery", "/voice-turn/delivery", "/voice-turn",
  ]);
  assert.equal(calls[2].body.deliveryTracking, true);
});

test("surfaces acknowledgement failures and does not start the next turn", async () => {
  const errors = [];
  const adapter = createPhoneBrainAdapter({
    deliveryTracking: true,
    onDeliveryError: (error) => errors.push(error.message),
    authFetch: async () => response({}, false),
  });

  await adapter.acknowledgeSegment({ turnId: "previous", index: 0 });
  await assert.rejects(adapter({ transcript: "Next", turnId: "next" }), /save live-call playback history/);
  assert.equal(errors.length, 1);
});

test("sends the interrupted state after pending delivery acknowledgement settles", async () => {
  let release;
  let body;
  const gate = new Promise((resolve) => { release = resolve; });
  const previous = {
    turnId: "old", status: "interrupted", fullText: "First. Later.",
    committedText: "", committedSegmentIds: [], interjectionText: "Wait",
  };
  const adapter = createPhoneBrainAdapter({
    deliveryTracking: true,
    onSegmentAcknowledged: ({ segmentId, text }) => {
      previous.committedText = text;
      previous.committedSegmentIds.push(segmentId);
    },
    authFetch: async (url, options) => {
      if (url === "/voice-turn/delivery") {
        await gate;
      } else {
        body = JSON.parse(options.body);
      }
      return response({ text: "Okay." });
    },
  });
  adapter.acknowledgeSegment({ turnId: "old", index: 0, segmentId: "old:s0", text: "First." });
  const next = adapter({ transcript: "Wait", turnId: "new", previousInterruptedTurn: previous });
  await Promise.resolve();
  assert.equal(body, undefined);
  release();
  await next;
  assert.equal(body.previousInterruptedTurn.committedText, "First.");
  assert.deepEqual(body.previousInterruptedTurn.committedSegmentIds, ["old:s0"]);
});

test("emits brain turn and audio retrieval stages with the turn correlation id", async () => {
  const originalCreateObjectURL = URL.createObjectURL;
  URL.createObjectURL = () => "blob:test-audio";
  const events = [];
  const adapter = createPhoneBrainAdapter({
    authFetch: async (url) => {
      if (url === "/voice-turn") {
        return response({ audioUrl: "/voice-audio/clip" });
      }
      return response({}, true);
    },
    getPersonalityId: () => "persona-1",
    onUserTurn: () => {},
    emitStage: (event) => events.push(event),
  });

  const result = await adapter({ transcript: "Speak", messages: [], turnId: "turn-abc-123" });

  URL.createObjectURL = originalCreateObjectURL;
  assert.equal(result.audioUrl, "blob:test-audio");
  assert.deepEqual(
    events.map((event) => ({ stage: event.stage, outcome: event.outcome, turnId: event.turnId })),
    [
      { stage: "brain_turn.start", outcome: "success", turnId: "turn-abc-123" },
      { stage: "audio_retrieval", outcome: "success", turnId: "turn-abc-123" },
      { stage: "brain_turn.end", outcome: "success", turnId: "turn-abc-123" },
    ],
  );
  for (const event of events) {
    assert.equal(event.event, "voice.stage");
    assert.equal(typeof event.durationMs, "number");
    assert.equal(typeof event.turnId, "string");
  }
});

test("emits a failure brain turn stage when the brain endpoint fails", async () => {
  const events = [];
  const adapter = createPhoneBrainAdapter({
    authFetch: async () => response({ error: "Brain unavailable" }, false),
    getPersonalityId: () => "persona-1",
    onUserTurn: () => {},
    emitStage: (event) => events.push(event),
  });

  await assert.rejects(adapter({ transcript: "Hello", turnId: "turn-fail-1" }), /Brain unavailable/);

  const endEvent = events.at(-1);
  assert.equal(endEvent.stage, "brain_turn.end");
  assert.equal(endEvent.outcome, "failure");
  assert.equal(endEvent.turnId, "turn-fail-1");
});

function streamEvent(sequence, event, payload, extra = {}) {
  return {
    turnId: "turn-stream",
    segmentId: Number.isInteger(payload?.index) ? `turn-stream:s${payload.index}` : null,
    sequence,
    event,
    timestamp: 1,
    payload,
    ...extra,
  };
}

test("forwards streamed draft deltas before an interrupted turn ends", async () => {
  const encoder = new TextEncoder();
  const events = [
    streamEvent(1, "turn_started", { queueCapacity: 2 }),
    streamEvent(2, "text_delta", { text: "A growing draft" }),
    streamEvent(3, "cancelled", { reason: "aborted", deliveredSegments: 0 }),
  ];
  const deltas = [];
  const adapter = createPhoneBrainAdapter({
    authFetch: async () => ({
      ok: true,
      headers: { get: () => "application/x-ndjson" },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(events.map((event) => `${JSON.stringify(event)}\n`).join("")));
          controller.close();
        },
      }),
    }),
  });
  await assert.rejects(adapter({
    transcript: "Hello", turnId: "turn-stream", onTextDelta: (text) => deltas.push(text),
  }), { name: "AbortError" });
  assert.deepEqual(deltas, ["A growing draft"]);
});

test("plays the first audio segment before the rest of the stream arrives", async () => {
  const originalCreateObjectURL = URL.createObjectURL;
  URL.createObjectURL = (blob) => `blob:${blob.size}`;
  const segments = [];
  let releaseRest;
  let speaking = 0;
  const encoder = new TextEncoder();
  const responseBody = new ReadableStream({
    async start(controller) {
      const send = (event) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      send(streamEvent(1, "turn_started", { queueCapacity: 2 }));
      send(streamEvent(2, "text_segment", { index: 0, text: "Hello." }));
      send(streamEvent(3, "audio_segment", {
        index: 0,
        contentType: "audio/wav",
        encoding: "base64",
        audioBase64: btoa("one"),
        byteLength: 3,
        independentlyPlayable: true,
        headerIncluded: true,
        sfxTimeline: [{ tag: "giggle", position: "throughout", progress: 0.4 }],
      }));
      send(streamEvent(4, "segment_complete", { index: 0 }));
      await new Promise((resolve) => {
        releaseRest = resolve;
      });
      send(streamEvent(5, "text_segment", { index: 1, text: "There." }));
      send(streamEvent(6, "audio_segment", {
        index: 1,
        contentType: "audio/wav",
        encoding: "base64",
        audioBase64: btoa("two"),
        byteLength: 3,
        independentlyPlayable: true,
        headerIncluded: true,
      }));
      send(streamEvent(7, "segment_complete", { index: 1 }));
      send(streamEvent(8, "turn_complete", {
        text: "Hello. There.",
        segmentCount: 2,
        moodLabel: "calm",
      }));
      controller.close();
    },
  });
  const adapter = createPhoneBrainAdapter({
    authFetch: async () => ({
      ok: true,
      headers: { get: () => "application/x-ndjson; charset=utf-8" },
      body: responseBody,
    }),
    onAudioSegment: (segment) => {
      segments.push(segment);
      return true;
    },
  });

  const pending = adapter({
    transcript: "Hi",
    turnId: "turn-stream",
    beginSpeaking: () => {
      speaking += 1;
      return true;
    },
  });
  await new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (segments.length > 0) {
        resolve();
        return;
      }
      if (Date.now() - started > 1000) {
        reject(new Error("first segment did not arrive"));
        return;
      }
      setTimeout(check, 5);
    };
    check();
  });
  assert.equal(segments.length, 1);
  assert.equal(segments[0].index, 0);
  assert.deepEqual(segments[0].sfxTimeline, [{ tag: "giggle", position: "throughout", progress: 0.4 }]);
  assert.equal(speaking, 1);
  releaseRest();
  const result = await pending;
  URL.createObjectURL = originalCreateObjectURL;
  assert.equal(result.streamed, true);
  assert.equal(result.text, "Hello. There.");
  assert.equal(result.audioUrl, undefined);
  assert.equal(segments.length, 2);
  assert.equal(speaking, 1);
});

test("aborts an in-flight stream without returning a completed reply", async () => {
  let releaseRest;
  const encoder = new TextEncoder();
  const responseBody = new ReadableStream({
    async start(controller) {
      controller.enqueue(encoder.encode(`${JSON.stringify(streamEvent(1, "turn_started", { queueCapacity: 2 }))}\n`));
      await new Promise((resolve) => {
        releaseRest = resolve;
      });
      controller.close();
    },
  });
  const adapter = createPhoneBrainAdapter({
    authFetch: async () => ({
      ok: true,
      headers: { get: () => "application/x-ndjson" },
      body: responseBody,
    }),
  });
  const pending = adapter({ transcript: "Hi", turnId: "turn-stream" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  adapter.abort("interrupted");
  releaseRest();
  await assert.rejects(pending, /aborted/i);
});
