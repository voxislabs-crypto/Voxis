/**
 * Fish Audio adapter. fetch is injected. These tests do not call Fish.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  FISH_DEFAULT_REFERENCE_ID,
  FISH_FREE_MODEL,
  FISH_PARAGRAPH_CHAR_BUDGET,
  FISH_TTS_URL,
  resolveFishModel,
  speakFishParagraphs,
  splitFishSpeech,
  synthesizeFishSpeech,
} from "../services/fishAudioAdapter.js";

const TEST_KEY = "fish-test-key-not-real";

function restorePaidFlag(previous) {
  if (previous === undefined) delete process.env.FISH_ALLOW_PAID_MODEL;
  else process.env.FISH_ALLOW_PAID_MODEL = previous;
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
    delete process.env.FISH_ALLOW_PAID_MODEL;
  });

  it("keeps a blank or free model on s2.1-pro-free", () => {
    expect(resolveFishModel("")).toEqual({ model: FISH_FREE_MODEL, modelCoerced: false });
    expect(resolveFishModel(FISH_FREE_MODEL)).toEqual({ model: FISH_FREE_MODEL, modelCoerced: false });
  });

  it("sends a paid model only when the allow flag is on", () => {
    expect(resolveFishModel("s2.1-pro")).toEqual({ model: FISH_FREE_MODEL, modelCoerced: true });
    process.env.FISH_ALLOW_PAID_MODEL = "true";
    expect(resolveFishModel("s2.1-pro")).toEqual({ model: "s2.1-pro", modelCoerced: false });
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
});

describe("synthesizeFishSpeech", () => {
  let previousPaid;

  afterEach(() => {
    restorePaidFlag(previousPaid);
  });

  it("sends the free model header, wav, and the starting voice", async () => {
    previousPaid = process.env.FISH_ALLOW_PAID_MODEL;
    delete process.env.FISH_ALLOW_PAID_MODEL;
    const { calls, fetchImpl } = captureFetch(jsonResponse({ body: "RIFF-audio" }));

    const audio = await synthesizeFishSpeech({
      text: "Hello from Fish.",
      apiKey: TEST_KEY,
      speed: 1.25,
      fetchImpl,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(FISH_TTS_URL);
    expect(calls[0].init.headers.model).toBe(FISH_FREE_MODEL);
    expect(calls[0].init.headers.Authorization).toBe(`Bearer ${TEST_KEY}`);
    expect(sentBody(calls[0])).toMatchObject({
      text: "Hello from Fish.",
      reference_id: FISH_DEFAULT_REFERENCE_ID,
      format: "wav",
      latency: "balanced",
      normalize: true,
      prosody: { speed: 1.25, volume: 0 },
    });
    expect(audio.engine).toBe("fish");
    expect(audio.contentType).toBe("audio/wav");
    expect(audio.voiceId).toBe(FISH_DEFAULT_REFERENCE_ID);
    expect(audio.model).toBe(FISH_FREE_MODEL);
    expect(audio.modelCoerced).toBe(false);
    expect(audio.buffer.toString()).toBe("RIFF-audio");
  });

  it("lets a reference id override the starting voice", async () => {
    const { calls, fetchImpl } = captureFetch(jsonResponse({ body: "RIFF" }));
    const voiceId = "abc123voice";
    await synthesizeFishSpeech({
      text: "Override.",
      apiKey: TEST_KEY,
      referenceId: `  ${voiceId}  `,
      fetchImpl,
    });
    expect(sentBody(calls[0]).reference_id).toBe(voiceId);
  });

  it("keeps a paid model name off the request unless the flag is on", async () => {
    previousPaid = process.env.FISH_ALLOW_PAID_MODEL;
    delete process.env.FISH_ALLOW_PAID_MODEL;
    const blocked = captureFetch(jsonResponse({ body: "RIFF" }));
    const coerced = await synthesizeFishSpeech({
      text: "Stay free.",
      apiKey: TEST_KEY,
      model: "s2.1-pro",
      fetchImpl: blocked.fetchImpl,
    });
    expect(blocked.calls[0].init.headers.model).toBe(FISH_FREE_MODEL);
    expect(coerced.modelCoerced).toBe(true);

    process.env.FISH_ALLOW_PAID_MODEL = "true";
    const allowed = captureFetch(jsonResponse({ body: "RIFF" }));
    const paid = await synthesizeFishSpeech({
      text: "Paid opt in.",
      apiKey: TEST_KEY,
      model: "s2.1-pro",
      fetchImpl: allowed.fetchImpl,
    });
    expect(allowed.calls[0].init.headers.model).toBe("s2.1-pro");
    expect(paid.modelCoerced).toBe(false);
  });

  it("clamps speed into the Fish range", async () => {
    const { calls, fetchImpl } = captureFetch(jsonResponse({ body: "RIFF" }));
    await synthesizeFishSpeech({
      text: "Fast.",
      apiKey: TEST_KEY,
      speed: 9,
      latency: "nope",
      fetchImpl,
    });
    expect(sentBody(calls[0]).prosody.speed).toBe(2);
    expect(sentBody(calls[0]).latency).toBe("balanced");
  });

  it("concatenates chunked audio in order", async () => {
    const { fetchImpl } = captureFetch(jsonResponse({
      chunks: [Buffer.from("RIFF"), Buffer.from("-part")],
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

  it("names Settings when the key is missing and does not call Fish", async () => {
    const { calls, fetchImpl } = captureFetch(jsonResponse({ body: "RIFF" }));
    await expect(synthesizeFishSpeech({
      text: "No key.",
      apiKey: "   ",
      fetchImpl,
    })).rejects.toThrow(/Voice Provider Credentials/);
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
      expect(error.message).toMatch(/did not switch to a paid model/);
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
