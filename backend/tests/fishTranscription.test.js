/**
 * Fish transcription request shape. fetch is injected. These tests do not call Fish.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  FISH_STT_DIRECT_MODEL,
  FISH_STT_DIRECT_URL,
  FISH_STT_KEYTERMS,
  FISH_STT_OPTIONS_KEY,
  FISH_TRANSCRIBE_MODEL,
  FISH_TRANSCRIBE_URL,
  cleanFishTranscript,
  fishTranscriptionRequest,
  normalizeFishKeyterms,
  resolveFishSttModel,
  transcribeWithFish,
} from "../services/fishTranscription.js";

const TEST_KEY = "gateway-test-key-not-real";

describe("fish transcription keyterms", () => {
  const previous = process.env.FISH_STT_MODEL;

  afterEach(() => {
    if (previous === undefined) delete process.env.FISH_STT_MODEL;
    else process.env.FISH_STT_MODEL = previous;
  });

  it("sends Voxis and Ara on the Transcribe 2 Pro request", () => {
    delete process.env.FISH_STT_MODEL;
    const request = fishTranscriptionRequest({
      audioBase64: "AAAA",
      mediaType: "audio/wav",
      language: "en",
    });
    expect(request.model).toBe(FISH_TRANSCRIBE_MODEL);
    expect(request.model).toBe("fish-audio/transcribe-2-pro");
    expect(FISH_STT_OPTIONS_KEY).toBe("fishAudio");
    expect(request.body.providerOptions.fishAudio.keyterms).toEqual(["Voxis", "Ara"]);
    expect(request.body.providerOptions.fishAudio.language).toBe("en");
    expect(request.body.providerOptions.fishAudio.ignoreTimestamps).toBe(true);
    expect(request.body.mediaType).toBe("audio/wav");
    expect(FISH_STT_KEYTERMS).toEqual(["Voxis", "Ara"]);
  });

  it("drops blank, duplicate, and illegal keyterms", () => {
    expect(normalizeFishKeyterms(["Voxis", " Voxis ", "", "Ara", "bad,term", "ok name"])).toEqual([
      "Voxis",
      "Ara",
      "ok name",
    ]);
  });

  it("strips speaker tokens from the transcript", () => {
    expect(cleanFishTranscript("<|speaker:0|> Hey Voxis <|speaker:1|> Ara")).toBe("Hey Voxis Ara");
  });

  it("uses FISH_STT_MODEL when the operator swaps the string", () => {
    process.env.FISH_STT_MODEL = "fish-audio/transcribe-1";
    expect(resolveFishSttModel()).toBe("fish-audio/transcribe-1");
  });

  it("sends the keyterms to the direct Fish Audio ASR endpoint for keyterm-bearing STT", async () => {
    delete process.env.FISH_STT_MODEL;
    const calls = [];
    const result = await transcribeWithFish({
      audio: Buffer.from("RIFF"),
      mediaType: "audio/wav",
      language: "en",
      apiKey: TEST_KEY,
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            text: "<|speaker:0|> Hey Voxis this is Ara",
            language: "English",
            language_code: "en",
          }),
        };
      },
    });

    // Keyterms only reach the Fish model on the direct ASR endpoint; the Gateway
    // transcription path drops them, so keyterm-bearing STT goes straight to Fish.
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(FISH_STT_DIRECT_URL);
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.headers.Authorization).toBe(`Bearer ${TEST_KEY}`);
    expect(calls[0].init.headers["model"]).toBe(FISH_STT_DIRECT_MODEL);
    const form = calls[0].init.body;
    expect(form.getAll("keyterms")).toEqual(["Voxis", "Ara"]);
    expect(form.get("language")).toBe("en");
    expect(form.get("ignore_timestamps")).toBe("true");
    expect(result.text).toBe("Hey Voxis this is Ara");
    expect(result.model).toBe(FISH_STT_DIRECT_MODEL);
    expect(result.keyterms).toEqual(["Voxis", "Ara"]);
  });

  it("keeps the gateway transcription request for keyterm-less STT", async () => {
    delete process.env.FISH_STT_MODEL;
    const calls = [];
    const result = await transcribeWithFish({
      audio: Buffer.from("RIFF"),
      mediaType: "audio/wav",
      language: "en",
      keyterms: [],
      apiKey: TEST_KEY,
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            text: "Hey Voxis this is Ara",
            language: "en",
          }),
        };
      },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(FISH_TRANSCRIBE_URL);
    expect(calls[0].init.headers["ai-model-id"]).toBe(FISH_TRANSCRIBE_MODEL);
    const body = JSON.parse(calls[0].init.body);
    expect(body.providerOptions.fishAudio.keyterms).toEqual([]);
    expect(result.model).toBe(FISH_TRANSCRIBE_MODEL);
  });

  it("requires a Fish Audio key for keyterm-bearing STT", async () => {
    await expect(
      transcribeWithFish({
        audio: Buffer.from("RIFF"),
        language: "en",
        apiKey: "",
        env: {},
        fetchImpl: async () => {
          throw new Error("network should stay unused");
        },
      }),
    ).rejects.toThrow(/Fish Audio API key/);
  });
});
