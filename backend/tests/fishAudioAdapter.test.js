/**
 * Fish Audio adapter. fetch is injected. These tests do not call Fish.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  FISH_DEFAULT_REFERENCE_ID,
  FISH_GATEWAY_MODEL,
  FISH_GATEWAY_SLOW_FREE_MODEL,
  FISH_PARAGRAPH_CHAR_BUDGET,
  FISH_TTS_URL,
  resolveFishModel,
  speakFishParagraphs,
  splitFishSpeech,
  synthesizeFishSpeech,
} from "../services/fishAudioAdapter.js";

const TEST_KEY = "gateway-test-key-not-real";

function restoreGatewayModel(previous) {
  if (previous === undefined) delete process.env.FISH_GATEWAY_MODEL;
  else process.env.FISH_GATEWAY_MODEL = previous;
}

function gatewayAudio(bytes) {
  return JSON.stringify({ audio: Buffer.from(bytes).toString("base64") });
}

function jsonResponse({ ok = true, status = 200, body = "", chunks = null } = {}) {
  return {
    ok,
    status,
    text: async () => body,
    arrayBuffer: async () => Buffer.from(body),
    body: chunks
      ? {
          getReader() {
            let index = 0;
            return {
              async read() {
                if (index >= chunks.length) return { done: true, value: undefined };
                const value = chunks[index];
                index += 1;
                return { done: false, value };
              },
            };
          },
        }
      : null,
  };
}

function captureFetch(response) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return typeof response === "function" ? response(url, init) : response;
  };
  return { calls, fetchImpl };
}

function sentBody(call) {
  return JSON.parse(call.init.body);
}

describe("resolveFishModel", () => {
  afterEach(() => {
    delete process.env.FISH_GATEWAY_MODEL;
  });

  it("keeps a blank request on the Gateway s3-pro model", () => {
    expect(resolveFishModel("")).toEqual({ model: FISH_GATEWAY_MODEL, modelCoerced: false });
    expect(resolveFishModel(FISH_GATEWAY_MODEL)).toEqual({ model: FISH_GATEWAY_MODEL, modelCoerced: false });
  });

  it("keeps the slower free endpoint when that Gateway id is requested", () => {
    expect(resolveFishModel(FISH_GATEWAY_SLOW_FREE_MODEL)).toEqual({
      model: FISH_GATEWAY_SLOW_FREE_MODEL,
      modelCoerced: false,
    });
  });

  it("maps a direct Fish model name onto the Gateway default", () => {
    expect(resolveFishModel("s2.1-pro")).toEqual({ model: FISH_GATEWAY_MODEL, modelCoerced: true });
    expect(resolveFishModel("s2.1-pro-free")).toEqual({ model: FISH_GATEWAY_MODEL, modelCoerced: true });
  });

  it("uses FISH_GATEWAY_MODEL when the operator swaps the string", () => {
    process.env.FISH_GATEWAY_MODEL = FISH_GATEWAY_SLOW_FREE_MODEL;
    expect(resolveFishModel("s2.1-pro")).toEqual({
      model: FISH_GATEWAY_SLOW_FREE_MODEL,
      modelCoerced: true,
    });
    expect(resolveFishModel(FISH_GATEWAY_SLOW_FREE_MODEL)).toEqual({
      model: FISH_GATEWAY_SLOW_FREE_MODEL,
      modelCoerced: false,
    });
  });
});

describe("splitFishSpeech", () => {
  it("keeps a short line as one piece", () => {
    expect(splitFishSpeech("Hello there.")).toEqual([
      { text: "Hello there.", pauseMs: 0 },
    ]);
  });

  it("splits a ramble on blank lines and keeps each paragraph under the budget", () => {
    const first = "He starts in one breath and keeps going without a break.";
    const second = "Then the next paragraph picks up after he finally stops.";
    const pieces = splitFishSpeech(`${first}\n\n${second}`);
    expect(pieces.map((piece) => piece.text)).toEqual([first, second]);
    expect(pieces[0].pauseMs).toBeGreaterThan(0);
    expect(pieces[1].pauseMs).toBe(0);
  });

  it("breaks one long block into paragraph-sized groups", () => {
    const sentence = "He keeps talking about the same door for a while. ";
    const ramble = sentence.repeat(20).trim();
    const pieces = splitFishSpeech(ramble);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) {
      expect(piece.text.length).toBeLessThanOrEqual(FISH_PARAGRAPH_CHAR_BUDGET);
    }
    expect(pieces.map((piece) => piece.text).join(" ")).toBe(ramble);
  });

  it("balances long replies into at most two chunks when requested", () => {
    const sentence = "He keeps talking about the same door for a while. ";
    const ramble = sentence.repeat(20).trim();
    const pieces = splitFishSpeech(ramble, { maxChunks: 2 });

    expect(pieces).toHaveLength(2);
    expect(pieces.map((piece) => piece.text).join(" ")).toBe(ramble);
    expect(Math.abs(pieces[0].text.length - pieces[1].text.length)).toBeLessThanOrEqual(60);
    expect(pieces[0].pauseMs).toBeGreaterThan(0);
    expect(pieces[1].pauseMs).toBe(0);
  });
});

describe("speakFishParagraphs", () => {
  it("speaks each paragraph and continues after one timeout", async () => {
    const calls = [];
    const ready = [];
    const outcome = await speakFishParagraphs({
      text: "First paragraph stays short.\n\nSecond paragraph follows.",
      synthesize: async ({ text }) => {
        calls.push(text);
        if (calls.length === 1) {
          const error = new Error("Fish Audio timed out after 20000ms.");
          error.ttsProvider = "fish";
          error.ttsProviderCode = "timeout";
          throw error;
        }
        return {
          buffer: Buffer.from(`RIFF-${text}`),
          contentType: "audio/wav",
          engine: "fish",
        };
      },
      onParagraph: async (paragraph) => {
        ready.push(paragraph.text);
      },
    });

    expect(calls).toEqual([
      "First paragraph stays short.",
      "Second paragraph follows.",
    ]);
    expect(ready).toEqual(["Second paragraph follows."]);
    expect(outcome.results).toHaveLength(1);
    expect(outcome.failures).toHaveLength(1);
  });

  it("limits a long reply to two Fish requests when configured", async () => {
    const calls = [];
    const text = "This is a full sentence about the same topic. ".repeat(20);
    const outcome = await speakFishParagraphs({
      text,
      maxChunks: 2,
      synthesize: async ({ text: chunk }) => {
        calls.push(chunk);
        return { buffer: Buffer.from("audio"), contentType: "audio/wav", engine: "fish" };
      },
    });

    expect(calls).toHaveLength(2);
    expect(calls.join(" ")).toBe(text.trim());
    expect(outcome.results).toHaveLength(2);
  });
});

describe("synthesizeFishSpeech", () => {
  let previousGatewayModel;

  afterEach(() => {
    restoreGatewayModel(previousGatewayModel);
  });

  it("sends the Gateway model, wav, and the starting voice", async () => {
    previousGatewayModel = process.env.FISH_GATEWAY_MODEL;
    delete process.env.FISH_GATEWAY_MODEL;
    const { calls, fetchImpl } = captureFetch(jsonResponse({ body: gatewayAudio("RIFF-audio") }));

    const audio = await synthesizeFishSpeech({
      text: "Hello from Fish.",
      apiKey: TEST_KEY,
      speed: 1.25,
      latency: "low",
      referenceAudio: Buffer.from("raw-clip"),
      fetchImpl,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(FISH_TTS_URL);
    expect(calls[0].init.headers["ai-model-id"]).toBe(FISH_GATEWAY_MODEL);
    expect(calls[0].init.headers["ai-speech-model-specification-version"]).toBe("4");
    expect(calls[0].init.headers.Authorization).toBe(`Bearer ${TEST_KEY}`);
    expect(sentBody(calls[0])).toEqual({
      text: "Hello from Fish.",
      voice: FISH_DEFAULT_REFERENCE_ID,
      outputFormat: "wav",
      speed: 1.25,
    });
    expect(audio.engine).toBe("fish");
    expect(audio.contentType).toBe("audio/wav");
    expect(audio.voiceId).toBe(FISH_DEFAULT_REFERENCE_ID);
    expect(audio.model).toBe(FISH_GATEWAY_MODEL);
    expect(audio.modelCoerced).toBe(false);
    expect(audio.buffer.toString()).toBe("RIFF-audio");
  });

  it("lets a reference id override the starting voice", async () => {
    const { calls, fetchImpl } = captureFetch(jsonResponse({ body: gatewayAudio("RIFF") }));
    const voiceId = "abc123voice";
    await synthesizeFishSpeech({
      text: "Override.",
      apiKey: TEST_KEY,
      referenceId: `  ${voiceId}  `,
      fetchImpl,
    });
    expect(sentBody(calls[0]).voice).toBe(voiceId);
  });

  it("maps a direct Fish model onto the Gateway model", async () => {
    previousGatewayModel = process.env.FISH_GATEWAY_MODEL;
    delete process.env.FISH_GATEWAY_MODEL;
    const blocked = captureFetch(jsonResponse({ body: gatewayAudio("RIFF") }));
    const coerced = await synthesizeFishSpeech({
      text: "Stay on the Gateway.",
      apiKey: TEST_KEY,
      model: "s2.1-pro",
      fetchImpl: blocked.fetchImpl,
    });
    expect(blocked.calls[0].init.headers["ai-model-id"]).toBe(FISH_GATEWAY_MODEL);
    expect(coerced.modelCoerced).toBe(true);

    process.env.FISH_GATEWAY_MODEL = FISH_GATEWAY_SLOW_FREE_MODEL;
    const swapped = captureFetch(jsonResponse({ body: gatewayAudio("RIFF") }));
    const slow = await synthesizeFishSpeech({
      text: "Slower free endpoint.",
      apiKey: TEST_KEY,
      model: "s2.1-pro",
      fetchImpl: swapped.fetchImpl,
    });
    expect(swapped.calls[0].init.headers["ai-model-id"]).toBe(FISH_GATEWAY_SLOW_FREE_MODEL);
    expect(slow.modelCoerced).toBe(true);
  });

  it("clamps speed into the Fish range", async () => {
    const { calls, fetchImpl } = captureFetch(jsonResponse({ body: gatewayAudio("RIFF") }));
    await synthesizeFishSpeech({
      text: "Fast.",
      apiKey: TEST_KEY,
      speed: 9,
      latency: "nope",
      fetchImpl,
    });
    expect(sentBody(calls[0]).speed).toBe(2);
    expect(sentBody(calls[0]).latency).toBeUndefined();
  });

  it("decodes the Gateway audio string", async () => {
    const { fetchImpl } = captureFetch(jsonResponse({
      body: gatewayAudio("RIFF-part"),
    }));
    const audio = await synthesizeFishSpeech({
      text: "Chunked.",
      apiKey: TEST_KEY,
      fetchImpl,
    });
    expect(audio.buffer.toString()).toBe("RIFF-part");
    expect(audio.byteLength).toBe(9);
    expect(audio.firstByteMs).toBeGreaterThanOrEqual(0);
  });

  it("shrinks a Fish WAV data chunk that claims about 4GB", async () => {
    const pcm = Buffer.alloc(8, 1);
    const wav = Buffer.alloc(44 + pcm.length);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(0xffffffff, 4);
    wav.write("WAVE", 8);
    wav.write("fmt ", 12);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(44100, 24);
    wav.writeUInt32LE(88200, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(4294967040, 40);
    pcm.copy(wav, 44);

    const { fetchImpl } = captureFetch(jsonResponse({ body: gatewayAudio(wav) }));
    const audio = await synthesizeFishSpeech({
      text: "Hi there.",
      apiKey: TEST_KEY,
      fetchImpl,
    });

    expect(audio.buffer.readUInt32LE(4)).toBe(audio.buffer.length - 8);
    expect(audio.buffer.readUInt32LE(40)).toBe(8);
    expect(audio.buffer.subarray(44)).toEqual(pcm);
  });

  it("rebuilds a Fish WAV when a chunk before the samples lies about its size", async () => {
    const pcm = Buffer.from([9, 8, 7, 6, 5, 4, 3, 2]);
    const junk = Buffer.alloc(300, 0);
    const wav = Buffer.alloc(44 + junk.length + 8 + pcm.length);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(0xffffffff, 4);
    wav.write("WAVE", 8);
    wav.write("fmt ", 12);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(44100, 24);
    wav.writeUInt32LE(88200, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("JUNK", 36);
    wav.writeUInt32LE(0xffffffff, 40);
    junk.copy(wav, 44);
    const dataAt = 44 + junk.length;
    wav.write("data", dataAt);
    wav.writeUInt32LE(4294967040, dataAt + 4);
    pcm.copy(wav, dataAt + 8);

    const { fetchImpl } = captureFetch(jsonResponse({ body: gatewayAudio(wav) }));
    const audio = await synthesizeFishSpeech({
      text: "Hi there.",
      apiKey: TEST_KEY,
      fetchImpl,
    });

    expect(audio.buffer.length).toBe(44 + pcm.length);
    expect(audio.buffer.readUInt32LE(4)).toBe(audio.buffer.length - 8);
    expect(audio.buffer.readUInt32LE(40)).toBe(pcm.length);
    expect(audio.buffer.subarray(44)).toEqual(pcm);
    expect(audio.buffer.toString("ascii", 36, 40)).toBe("data");
  });

  it("leaves a WAV whose chunk sizes already match the file", async () => {
    const pcm = Buffer.alloc(4, 2);
    const wav = Buffer.alloc(44 + pcm.length);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVE", 8);
    wav.write("fmt ", 12);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(22050, 24);
    wav.writeUInt32LE(44100, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(pcm.length, 40);
    pcm.copy(wav, 44);
    const before = Buffer.from(wav);

    const { fetchImpl } = captureFetch(jsonResponse({ body: gatewayAudio(wav) }));
    const audio = await synthesizeFishSpeech({
      text: "Steady.",
      apiKey: TEST_KEY,
      fetchImpl,
    });

    expect(audio.buffer).toEqual(before);
  });

  it("names the Gateway key when it is missing and does not call the Gateway", async () => {
    const { calls, fetchImpl } = captureFetch(jsonResponse({ body: gatewayAudio("RIFF") }));
    await expect(synthesizeFishSpeech({
      text: "No key.",
      apiKey: "   ",
      fetchImpl,
    })).rejects.toThrow(/AI_GATEWAY_API_KEY/);
    expect(calls).toHaveLength(0);
  });

  it("redacts a key that the error body echoes", async () => {
    const { fetchImpl } = captureFetch(jsonResponse({
      ok: false,
      status: 402,
      body: `balance empty for ${TEST_KEY}`,
    }));
    await expect(synthesizeFishSpeech({
      text: "Bill me not.",
      apiKey: TEST_KEY,
      fetchImpl,
    })).rejects.toThrow(/\[redacted\]/);

    try {
      await synthesizeFishSpeech({
        text: "Bill me not.",
        apiKey: TEST_KEY,
        fetchImpl,
      });
    } catch (error) {
      expect(error.statusCode).toBe(402);
      expect(error.ttsProvider).toBe("fish");
      expect(error.message).not.toContain(TEST_KEY);
      expect(error.message).toMatch(/did not switch the Gateway model/);
    }
  });

  it("cancels when the caller signal is already aborted", async () => {
    const { calls, fetchImpl } = captureFetch(jsonResponse({ body: "RIFF" }));
    const signal = AbortSignal.abort();
    await expect(synthesizeFishSpeech({
      text: "Stop.",
      apiKey: TEST_KEY,
      signal,
      fetchImpl,
    })).rejects.toMatchObject({ ttsProviderCode: "aborted" });
    expect(calls).toHaveLength(0);
  });

  it("rejects when the caller aborts the in-flight request", async () => {
    const controller = new AbortController();
    const fetchImpl = (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        const error = new Error("The operation was aborted");
        error.name = "AbortError";
        reject(error);
      });
    });
    const pending = synthesizeFishSpeech({
      text: "Interrupt.",
      apiKey: TEST_KEY,
      signal: controller.signal,
      timeoutMs: 5000,
      fetchImpl,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ ttsProviderCode: "aborted" });
  });
});
