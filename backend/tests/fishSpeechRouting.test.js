/**
 * Explicit Fish stays on Fish. The adapter is mocked, so this does not call Fish
 * and does not start Piper or Sopro.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const fishCalls = vi.hoisted(() => ({ count: 0, fail: false, last: null }));

vi.mock("../models/settingsModel.js", async () => {
  const actual = await vi.importActual("../models/settingsModel.js");
  return {
    ...actual,
    getTtsCredential: (provider) => (
      provider === "fish" ? null : actual.getTtsCredential(provider)
    ),
  };
});

vi.mock("../services/fishAudioAdapter.js", async () => {
  const actual = await vi.importActual("../services/fishAudioAdapter.js");
  return {
    ...actual,
    synthesizeFishSpeech: async (args) => {
      fishCalls.count += 1;
      fishCalls.last = args;
      if (fishCalls.fail) {
        const error = new Error("Fish failed closed.");
        error.statusCode = 502;
        error.ttsProvider = "fish";
        throw error;
      }
      return {
        buffer: Buffer.from("RIFFfish"),
        contentType: "audio/wav",
        engine: "fish",
        voiceId: args.referenceId,
        model: "fish-audio/s3-pro",
        modelCoerced: false,
      };
    },
  };
});

const ENV_KEYS = [
  "TTS_ENGINE",
  "TTS_DEBUG_PROVIDER_LOCK",
  "TTS_DISABLE_KOKORO",
  "SOPRO_CHAT",
  "FISH_API_KEY",
  "FISH_ALLOW_PAID_MODEL",
  "AI_GATEWAY_API_KEY",
  "FISH_GATEWAY_MODEL",
];

function snapshotEnv() {
  return Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
}

function restoreEnv(previous) {
  for (const key of ENV_KEYS) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
}

describe("generateSpeechAudio fish", () => {
  let previous = {};

  afterEach(() => {
    fishCalls.count = 0;
    fishCalls.fail = false;
    fishCalls.last = null;
    vi.restoreAllMocks();
    restoreEnv(previous);
  });

  function enableFish() {
    previous = snapshotEnv();
    process.env.TTS_ENGINE = "auto";
    process.env.TTS_DEBUG_PROVIDER_LOCK = "false";
    process.env.TTS_DISABLE_KOKORO = "true";
    delete process.env.SOPRO_CHAT;
    delete process.env.FISH_API_KEY;
    delete process.env.FISH_ALLOW_PAID_MODEL;
    delete process.env.FISH_GATEWAY_MODEL;
    process.env.AI_GATEWAY_API_KEY = "gateway-test-key-not-real";
  }

  it("returns Fish audio for an explicit Fish profile and does not call the network", async () => {
    enableFish();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network should stay unused"));
    const { generateSpeechAudio, getAutoEngineOrder } = await import("../services/ttsService.js");

    const audio = await generateSpeechAudio({
      personality: { id: 990201, moodState: { valence: 0, arousal: 0, dominance: 0 } },
      text: "Hello from Fish.",
      voiceProfile: {
        engine: "fish",
        fishReferenceId: "profile-voice",
        rate: 1.1,
        realismEnabled: false,
      },
      signal: null,
    });

    expect(audio.engine).toBe("fish");
    expect(audio.contentType).toBe("audio/wav");
    expect(fishCalls.count).toBe(1);
    expect(fishCalls.last.referenceId).toBe("profile-voice");
    expect(fishCalls.last.apiKey).toBe("gateway-test-key-not-real");
    expect(getAutoEngineOrder({ engine: "fish" })).not.toContain("fish");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("stops when Fish fails instead of calling another provider", async () => {
    enableFish();
    fishCalls.fail = true;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network should stay unused"));
    const { generateSpeechAudio } = await import("../services/ttsService.js");
    const signal = AbortSignal.abort();

    await expect(generateSpeechAudio({
      personality: { id: 990201, moodState: { valence: 0, arousal: 0, dominance: 0 } },
      text: "This Fish line should fail closed.",
      voiceProfile: { engine: "fish", realismEnabled: false },
      signal,
    })).rejects.toThrow(/Fish failed closed/);
    expect(fishCalls.count).toBe(1);
    expect(fishCalls.last.signal).toBe(signal);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
