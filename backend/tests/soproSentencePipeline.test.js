import { describe, expect, it } from "vitest";
import { splitIntoChunks } from "../services/chunkSpeech.js";
import {
  encodeSoproSentenceEvent,
  synthesizeSoproSentences,
} from "../services/soproAdapter.js";
import {
  parseSoproSentenceLine,
  readSoproSentenceStream,
} from "../../frontend/src/voice/soproSentenceStream.js";

function wav(label) {
  return Buffer.concat([Buffer.from("RIFF"), Buffer.from(label)]);
}

describe("synthesizeSoproSentences", () => {
  it("speaks each sentence and hands the wav over before the next one starts", async () => {
    const order = [];
    const results = await synthesizeSoproSentences({
      text: "Yeah. Move now! No delays?",
      personalityId: 7,
      synthesize: async ({ text }) => {
        order.push(`start:${text}`);
        return {
          buffer: wav(text),
          contentType: "audio/wav",
          engine: "sopro",
          synthesisText: text,
        };
      },
      onSentenceReady: (sentence) => {
        order.push(`ready:${sentence.text}`);
      },
    });

    const chunks = splitIntoChunks("Yeah. Move now! No delays?");
    expect(order).toEqual([
      "start:Yeah.",
      "ready:Yeah.",
      "start:Move now!",
      "ready:Move now!",
      "start:No delays?",
      "ready:No delays?",
    ]);
    expect(results.map((sentence) => sentence.text)).toEqual(chunks.map((chunk) => chunk.text));
    expect(results[0].pauseMs).toBe(chunks[0].pauseMs);
    expect(results[1].pauseMs).toBe(chunks[1].pauseMs);
    expect(results[2].pauseMs).toBe(0);
    expect(results[0].index).toBe(0);
    expect(results[2].sentenceCount).toBe(3);
  });

  it("returns no sentences for blank text", async () => {
    const synthesize = async () => {
      throw new Error("should not speak");
    };
    await expect(synthesizeSoproSentences({
      text: "   ",
      personalityId: 7,
      synthesize,
    })).resolves.toEqual([]);
  });
});

describe("Sopro sentence stream framing", () => {
  it("encodes one playable wav line and reads it back", async () => {
    const event = encodeSoproSentenceEvent({
      buffer: wav("one"),
      contentType: "audio/wav",
      engine: "sopro",
      text: "Yeah.",
      index: 0,
      sentenceCount: 2,
      pauseMs: 120,
      telemetry: { chosenEngine: "sopro", fallbackUsed: false },
    });
    expect(event.audioBase64).not.toMatch(/"data"/);

    const parsed = parseSoproSentenceLine(JSON.stringify(event));
    expect(parsed.pauseMs).toBe(120);
    expect(parsed.text).toBe("Yeah.");
    expect(Buffer.from(parsed.bytes).subarray(0, 4).toString("ascii")).toBe("RIFF");

    const response = {
      body: {
        getReader() {
          const payload = `${JSON.stringify(event)}\n{"event":"done","sentenceCount":2}\n`;
          const parts = [payload.slice(0, 12), payload.slice(12)];
          let cursor = 0;
          return {
            async read() {
              if (cursor >= parts.length) return { done: true, value: undefined };
              const value = new TextEncoder().encode(parts[cursor]);
              cursor += 1;
              return { done: false, value };
            },
            releaseLock() {},
          };
        },
      },
    };

    const seen = [];
    const sentences = await readSoproSentenceStream(response, {
      onSentence: (sentence) => seen.push(sentence.text),
    });
    expect(seen).toEqual(["Yeah."]);
    expect(sentences).toHaveLength(1);
    expect(sentences[0].engine).toBe("sopro");
  });

  it("keeps earlier sentences when a later line fails", async () => {
    const first = encodeSoproSentenceEvent({
      buffer: wav("one"),
      text: "Yeah.",
      index: 0,
      sentenceCount: 2,
      pauseMs: 80,
    });
    const payload = `${JSON.stringify(first)}\n${JSON.stringify({ event: "error", message: "Sopro sentence failed." })}\n`;
    const response = {
      body: {
        getReader() {
          let sent = false;
          return {
            async read() {
              if (sent) return { done: true, value: undefined };
              sent = true;
              return { done: false, value: new TextEncoder().encode(payload) };
            },
            releaseLock() {},
          };
        },
      },
    };

    await expect(readSoproSentenceStream(response)).rejects.toMatchObject({
      message: "Sopro sentence failed.",
      partialSentences: [expect.objectContaining({ text: "Yeah." })],
    });
  });
});
