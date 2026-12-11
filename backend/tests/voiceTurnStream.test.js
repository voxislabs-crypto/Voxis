import { describe, expect, it, vi } from "vitest";

import { describeAudioPayload, isFishTtsBatchEnabled, runProgressiveSpeechTurn } from "../services/voiceTurnStream.js";
import {
  VOICE_TURN_STREAM_EVENTS,
  createVoiceTurnEventReducer,
} from "../../frontend/src/voice/live-call/voiceTurnStreamContract.js";

function wavBuffer() {
  const data = Buffer.alloc(2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(22050, 24);
  header.writeUInt32LE(44100, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function preparedReply() {
  return {
    personalityId: 7,
    personality: { id: 7, name: "Ara" },
    queryText: "hello",
    memoryFacts: [],
    moodState: { valence: 0.2, arousal: 0.1, dominance: 0.1 },
    moodLabel: "calm",
    advanceMood: true,
    llmMessages: [{ role: "user", content: "hello" }],
    generationOptions: { temperature: 0.85, maxTokens: null },
  };
}

async function runTurn(overrides = {}) {
  const events = [];
  const result = await runProgressiveSpeechTurn({
    turnId: "turn-1",
    prepared: preparedReply(),
    writeEvent: async (event) => {
      events.push(event);
    },
    synthesize: async (text) => ({
      buffer: wavBuffer(),
      contentType: "audio/wav",
      telemetry: { emotionFrame: { displayLabel: "Calm", intensity: 0.2, zone: "calm" } },
      text,
    }),
    persist: () => true,
    generate: async (_messages, onToken) => {
      await onToken("Hello there. ");
      await onToken("Second line.");
      return { reply: "Hello there. Second line.", model: "test-model" };
    },
    ...overrides,
  });
  return { events, result };
}

describe("voice turn stream contract", () => {
  it("describes a standalone wav segment from its header", () => {
    const described = describeAudioPayload(wavBuffer(), "audio/wav");
    expect(described.sampleRate).toBe(22050);
    expect(described.channels).toBe(1);
    expect(described.bitDepth).toBe(16);
    expect(described.independentlyPlayable).toBe(true);
    expect(described.headerIncluded).toBe(true);
    expect(described.encoding).toBe("base64");
    expect(Buffer.from(described.audioBase64, "base64").subarray(0, 4).toString("ascii")).toBe("RIFF");
  });

  it("accepts the required event names once and rejects stale or duplicate terminals", () => {
    expect(VOICE_TURN_STREAM_EVENTS).toEqual(expect.arrayContaining([
      "turn_started",
      "text_segment",
      "audio_segment",
      "segment_complete",
      "turn_complete",
      "cancelled",
      "error",
    ]));
    const reduce = createVoiceTurnEventReducer("turn-1");
    expect(reduce({ turnId: "other", sequence: 1, event: "turn_started", payload: {} }).reason).toBe("stale_turn");
    expect(reduce({ turnId: "turn-1", sequence: 1, event: "turn_started", payload: {} }).accept).toBe(true);
    expect(reduce({ turnId: "turn-1", sequence: 1, event: "turn_started", payload: {} }).reason).toBe("duplicate");
    expect(reduce({
      turnId: "turn-1",
      sequence: 2,
      event: "turn_complete",
      payload: { text: "Hi.", segmentCount: 0 },
    }).accept).toBe(true);
    expect(reduce({
      turnId: "turn-1",
      sequence: 3,
      event: "turn_complete",
      payload: { text: "Hi.", segmentCount: 0 },
    }).reason).toBe("after_terminal");
  });
});

describe("progressive speech turn", () => {
  it("synthesizes the first sentence before the model finishes and persists the reply once", async () => {
    let synthesizeStarted = false;
    let modelFinished = false;
    const persisted = [];
    const { events, result } = await runTurn({
      persist: (_prepared, text) => {
        persisted.push(text);
        return true;
      },
      generate: async (_messages, onToken) => {
        await onToken("Hello there. ");
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(synthesizeStarted).toBe(true);
        await onToken("Second line.");
        modelFinished = true;
        return { reply: "Hello there. Second line.", model: "test-model" };
      },
      synthesize: async () => {
        synthesizeStarted = true;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return {
          buffer: wavBuffer(),
          contentType: "audio/wav",
          telemetry: { emotionFrame: { displayLabel: "Calm" } },
        };
      },
    });

    expect(modelFinished).toBe(true);
    expect(result.status).toBe("complete");
    expect(persisted).toEqual(["Hello there. Second line."]);
    expect(events.map((event) => event.event)).toEqual([
      "turn_started",
      "text_segment",
      "audio_segment",
      "segment_complete",
      "text_segment",
      "audio_segment",
      "segment_complete",
      "turn_complete",
    ]);
    expect(events.every((event, index) => event.sequence === index + 1)).toBe(true);
    expect(events.every((event) => event.turnId === "turn-1")).toBe(true);
    expect(events[1].payload.text).toBe("Hello there.");
    expect(events[4].payload.index).toBe(1);
    expect(events.at(-1).payload.text).toBe("Hello there. Second line.");
    expect(events.at(-1).payload.segmentCount).toBe(2);
    expect(events.at(-1).payload.timing.firstAudioDeliveryOffsetMs).toBeLessThan(
      events.at(-1).payload.timing.turnCompleteOffsetMs,
    );
    const audio = events.find((event) => event.event === "audio_segment");
    expect(audio.payload.contentType).toBe("audio/wav");
    expect(audio.payload.sampleRate).toBe(22050);
    expect(audio.segmentId).toBe("turn-1:s0");
  });

  it("carries recent SFX tags across streamed segments for cooldown decisions", async () => {
    const recentAtDispatch = [];
    const { events } = await runTurn({
      synthesize: async (_text, context) => {
        recentAtDispatch.push(context.recentSfxTags);
        return {
          buffer: wavBuffer(),
          contentType: "audio/wav",
          sfx: context.index === 0 ? [{ tag: "giggle", position: "inline", progress: 0.5 }] : [],
        };
      },
    });

    expect(recentAtDispatch).toEqual([[], ["giggle"]]);
    expect(events.filter((event) => event.event === "audio_segment")[0].payload.sfxTimeline)
      .toEqual([expect.objectContaining({ tag: "giggle" })]);
  });

  it("holds the third segment until synthesis delivers one of the two queued segments", async () => {
    const seen = [];
    let releaseFirst;
    const firstGate = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    let synthCalls = 0;
    const { events } = await runTurn({
      writeEvent: async (event) => {
        seen.push(event);
      },
      generate: async (_messages, onToken) => {
        const flushing = onToken("One. Two. Three. ");
        await new Promise((resolve) => setTimeout(resolve, 15));
        expect(seen.filter((event) => event.event === "text_segment")).toHaveLength(2);
        expect(seen.some((event) => event.event === "audio_segment")).toBe(false);
        releaseFirst();
        await flushing;
        return { reply: "One. Two. Three.", model: "test-model" };
      },
      synthesize: () => {
        synthCalls += 1;
        const audio = { buffer: wavBuffer(), contentType: "audio/wav" };
        if (synthCalls === 1) {
          return firstGate.then(() => audio);
        }
        return Promise.resolve(audio);
      },
    });
    expect(events).toHaveLength(0);
    expect(seen.filter((event) => event.event === "audio_segment")).toHaveLength(3);
    expect(seen.at(-1).event).toBe("turn_complete");
  });

  it("does not persist when synthesis fails after the first segment", async () => {
    const persisted = [];
    const { events, result } = await runTurn({
      persist: (_prepared, text) => {
        persisted.push(text);
      },
      generate: async (_messages, onToken) => {
        await onToken("Hello there. Second line.");
        return { reply: "Hello there. Second line.", model: "test-model" };
      },
      synthesize: async (_text, context) => {
        if (context.index === 1) {
          throw new Error("synth failed");
        }
        return { buffer: wavBuffer(), contentType: "audio/wav" };
      },
    });
    expect(result.status).toBe("error");
    expect(persisted).toEqual([]);
    expect(events.some((event) => event.event === "turn_complete")).toBe(false);
    expect(events.at(-1).event).toBe("error");
    expect(events.at(-1).payload.recoverable).toBe(false);
    expect(events.at(-1).payload.deliveredSegments).toBe(1);
  });

  it("never queues fallback text after a provider fails following partial generation", async () => {
    const persisted = vi.fn();
    const { events, result } = await runTurn({
      persist: persisted,
      generate: async (_messages, onToken) => {
        await onToken("First provider sentence. ");
        throw new Error("primary provider disconnected");
      },
    });

    expect(result.status).toBe("error");
    expect(events.filter((event) => event.event === "text_segment").map((event) => event.payload.text))
      .toEqual(["First provider sentence."]);
    expect(events.some((event) => event.payload?.text?.includes("fallback"))).toBe(false);
    expect(events.at(-1).event).toBe("error");
    expect(persisted).not.toHaveBeenCalled();
  });

  it("drops a late synthesis result after cancellation and does not persist", async () => {
    const controller = new AbortController();
    let releaseSynth;
    const persisted = [];
    const { events, result } = await runTurn({
      signal: controller.signal,
      persist: () => {
        persisted.push("nope");
      },
      generate: async (_messages, onToken) => {
        const queued = onToken("Hello there. ");
        await vi.waitFor(() => {
          if (typeof releaseSynth !== "function") {
            throw new Error("synthesis has not started");
          }
        });
        controller.abort("client_disconnect");
        releaseSynth();
        await queued;
        return { reply: "Hello there.", model: "test-model" };
      },
      synthesize: () => new Promise((resolve) => {
        releaseSynth = () => resolve({ buffer: wavBuffer(), contentType: "audio/wav" });
      }),
    });
    expect(result.status).toBe("cancelled");
    expect(result.generatedText).toBe("Hello there.");
    expect(persisted).toEqual([]);
    expect(events.some((event) => event.event === "audio_segment")).toBe(false);
    expect(events.filter((event) => event.event === "cancelled")).toHaveLength(1);
    expect(events.at(-1).payload.reason).toBe("client_disconnect");
  });

  it("cancels before the first segment without persistence", async () => {
    const controller = new AbortController();
    const persisted = [];
    const { events, result } = await runTurn({
      signal: controller.signal,
      persist: () => persisted.push("nope"),
      generate: async () => new Promise((_resolve, reject) => {
        controller.signal.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          error.isAbort = true;
          reject(error);
        }, { once: true });
        controller.abort("aborted");
      }),
    });
    expect(result.status).toBe("cancelled");
    expect(persisted).toEqual([]);
    expect(events.some((event) => event.event === "audio_segment" || event.event === "turn_complete")).toBe(false);
  });
});

describe("synthetic stream overlap", () => {
  it("records first audio before the fake model stream resolves", async () => {
    const marks = [];
    const started = Date.now();
    const stamp = (name) => marks.push({ name, at: Date.now() - started });
    await runTurn({
      monotonicNow: () => Date.now(),
      generate: async (_messages, onToken) => {
        stamp("token-1");
        await onToken("Hello there. ");
        await new Promise((resolve) => setTimeout(resolve, 30));
        stamp("token-2");
        await onToken("Second line is longer.");
        stamp("model-done");
        return { reply: "Hello there. Second line is longer.", model: "synthetic" };
      },
      synthesize: async () => {
        stamp("tts-start");
        await new Promise((resolve) => setTimeout(resolve, 15));
        stamp("tts-end");
        return { buffer: wavBuffer(), contentType: "audio/wav" };
      },
    });
    const firstTts = marks.find((mark) => mark.name === "tts-start");
    const modelDone = marks.find((mark) => mark.name === "model-done");
    expect(firstTts.at).toBeLessThan(modelDone.at);
    console.log(`synthetic-stream-latency ${JSON.stringify(marks)}`);
  });
});


describe("Gateway Fish TTS packet batching", () => {
  it("isFishTtsBatchEnabled defaults on; FISH_TTS_BATCH=false/0/off/no disables it", () => {
    expect(isFishTtsBatchEnabled({})).toBe(true);
    expect(isFishTtsBatchEnabled({ FISH_TTS_BATCH: "true" })).toBe(true);
    expect(isFishTtsBatchEnabled({ FISH_TTS_BATCH: "1" })).toBe(true);
    expect(isFishTtsBatchEnabled({ FISH_TTS_BATCH: "false" })).toBe(false);
    expect(isFishTtsBatchEnabled({ FISH_TTS_BATCH: "0" })).toBe(false);
    expect(isFishTtsBatchEnabled({ FISH_TTS_BATCH: "off" })).toBe(false);
    expect(isFishTtsBatchEnabled({ FISH_TTS_BATCH: "no" })).toBe(false);
    expect(isFishTtsBatchEnabled({ FISH_TTS_BATCH: "FALSE" })).toBe(false);
  });

  it("with batchSpeech, synthesis starts only after the full reply exists", async () => {
    let modelFinished = false;
    let synthesizedBeforeFinish = false;
    const { events, result } = await runTurn({
      batchSpeech: true,
      generate: async (_messages, onToken) => {
        await onToken("Hello there. ");
        await new Promise((resolve) => setTimeout(resolve, 20));
        await onToken("Second line.");
        modelFinished = true;
        return { reply: "Hello there. Second line.", model: "slow-model" };
      },
      synthesize: async () => {
        synthesizedBeforeFinish = !modelFinished;
        return { buffer: wavBuffer(), contentType: "audio/wav" };
      },
    });

    expect(modelFinished).toBe(true);
    expect(synthesizedBeforeFinish).toBe(false);
    expect(result.status).toBe("complete");
    expect(result.model).toBe("slow-model");
    expect(result.deliveredSegments).toBe(1);
    const timing = events.at(-1).payload.timing;
    expect(timing.firstTokenOffsetMs).toBeLessThanOrEqual(timing.firstTtsDispatchOffsetMs);
    expect(timing.firstTtsDispatchOffsetMs).toBeLessThanOrEqual(timing.firstAudioDeliveryOffsetMs);
    expect(timing.firstAudioDeliveryOffsetMs).toBeLessThanOrEqual(timing.turnCompleteOffsetMs);
    expect(events.filter((event) => event.event === "audio_segment")).toHaveLength(1);
    expect(events.find((event) => event.event === "audio_segment").payload.index).toBe(0);
  });

  it("with batchSpeech, a multi-sentence reply is one TTS call and one audio segment", async () => {
    const synthTexts = [];
    const persisted = [];
    const { events, result } = await runTurn({
      batchSpeech: true,
      persist: (_prepared, text) => {
        persisted.push(text);
      },
      synthesize: async (text, context) => {
        synthTexts.push({ text, index: context.index, segmentId: context.segmentId });
        return { buffer: wavBuffer(), contentType: "audio/wav" };
      },
    });

    // One concatenated TTS request for the whole reply, not one per sentence.
    expect(synthTexts).toHaveLength(1);
    expect(synthTexts[0].text).toBe("Hello there. Second line.");
    expect(synthTexts[0].index).toBe(0);
    expect(synthTexts[0].segmentId).toBe("turn-1:s0");

    const byEvent = (name) => events.filter((event) => event.event === name);
    expect(byEvent("text_segment")).toHaveLength(1);
    expect(byEvent("audio_segment")).toHaveLength(1);
    expect(byEvent("segment_complete")).toHaveLength(1);
    expect(byEvent("audio_segment")[0].payload.index).toBe(0);
    expect(byEvent("text_segment")[0].payload).toEqual({ index: 0, text: "Hello there. Second line." });
    expect(byEvent("audio_segment")[0].segmentId).toBe("turn-1:s0");
    expect(byEvent("turn_complete")).toHaveLength(1);
    expect(byEvent("turn_complete")[0].payload.segmentCount).toBe(1);
    expect(result.status).toBe("complete");
    expect(result.deliveredSegments).toBe(1);
    expect(persisted).toEqual(["Hello there. Second line."]); // turn-state unchanged
    expect(events.every((event, index) => event.sequence === index + 1)).toBe(true);
    expect(byEvent("turn_complete")[0].payload.response).toMatchObject({
      turnId: "turn-1",
      channel: "voice",
      content: "Hello there. Second line.",
      generationStatus: "completed",
      deliveryStatus: "partially_delivered",
    });
  });

  it("keeps the complete generated text intact in one Fish request, including paragraphs", async () => {
    const text = `${"Long sentence, ".repeat(50)}done.\n\nNext paragraph!`;
    const synthesize = vi.fn(async () => ({ buffer: wavBuffer(), contentType: "audio/wav" }));
    const { events, result } = await runTurn({
      batchSpeech: true,
      synthesize,
      generate: async (_messages, onToken) => {
        await onToken(text.slice(0, 350));
        await onToken(text.slice(350));
        return { reply: text, model: "test" };
      },
    });
    expect(result.status).toBe("complete");
    expect(synthesize).toHaveBeenCalledTimes(1);
    expect(synthesize.mock.calls[0][0]).toBe(text);
    expect(events.find((event) => event.event === "text_segment").payload.text).toBe(text);
  });

  it("batched speech can still be interrupted before the single segment is delivered", async () => {
    const controller = new AbortController();
    const persisted = [];
    const { events, result } = await runTurn({
      batchSpeech: true,
      signal: controller.signal,
      persist: () => persisted.push("nope"),
      synthesize: () => new Promise((resolve) => {
        controller.abort("client_disconnect");
        resolve({ buffer: wavBuffer(), contentType: "audio/wav" });
      }),
    });
    expect(result.status).toBe("cancelled");
    expect(persisted).toEqual([]);
    expect(events.some((event) => event.event === "audio_segment")).toBe(false);
    expect(events.some((event) => event.event === "turn_complete")).toBe(false);
    expect(events.filter((event) => event.event === "cancelled")).toHaveLength(1);
    expect(events.at(-1).payload.reason).toBe("client_disconnect");
    expect(events.at(-1).payload.response).toMatchObject({
      turnId: "turn-1",
      channel: "voice",
      generationStatus: "cancelled",
      deliveryStatus: "cancelled",
    });
  });

  it("without batchSpeech, sentence packets keep one TTS call per sentence", async () => {
    const synthTexts = [];
    await runTurn({
      batchSpeech: false,
      synthesize: async (text) => {
        synthTexts.push(text);
        return { buffer: wavBuffer(), contentType: "audio/wav" };
      },
    });
    expect(synthTexts).toEqual(["Hello there.", "Second line."]);
  });

  it("non-Fish providers are unaffected because batchSpeech defaults off", async () => {
    const synthTexts = [];
    await runTurn({
      synthesize: async (text) => {
        synthTexts.push(text);
        return { buffer: wavBuffer(), contentType: "audio/wav" };
      },
    });
    expect(synthTexts).toEqual(["Hello there.", "Second line."]);
  });
});

