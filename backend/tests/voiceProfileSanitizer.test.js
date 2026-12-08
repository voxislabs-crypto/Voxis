import { describe, expect, it } from "vitest";
import { sanitizeVoiceProfile } from "../services/voiceProfileSanitizer.js";

const ENV_KEYS = ["TTS_DEBUG_PROVIDER_LOCK", "TTS_DISABLE_KOKORO"];

function withEnv(values, run) {
  const previous = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) {
    if (values[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = values[key];
    }
  }
  try {
    return run();
  } finally {
    for (const key of ENV_KEYS) {
      if (previous[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous[key];
      }
    }
  }
}

describe("sanitizeVoiceProfile engine allow list", () => {
  it("keeps openvoice when the debug lock is off", () => {
    withEnv({ TTS_DEBUG_PROVIDER_LOCK: "false", TTS_DISABLE_KOKORO: "true" }, () => {
      expect(sanitizeVoiceProfile({ engine: "openvoice" }).engine).toBe("openvoice");
    });
  });

  it("keeps openvoice when the debug lock is on", () => {
    withEnv({ TTS_DEBUG_PROVIDER_LOCK: "true", TTS_DISABLE_KOKORO: "true" }, () => {
      expect(sanitizeVoiceProfile({ engine: "openvoice" }).engine).toBe("openvoice");
    });
  });

  it("keeps sopro with the debug lock off and on", () => {
    withEnv({ TTS_DEBUG_PROVIDER_LOCK: "false", TTS_DISABLE_KOKORO: "true" }, () => {
      expect(sanitizeVoiceProfile({ engine: "sopro" }).engine).toBe("sopro");
    });
    withEnv({ TTS_DEBUG_PROVIDER_LOCK: "true", TTS_DISABLE_KOKORO: "true" }, () => {
      expect(sanitizeVoiceProfile({ engine: "sopro" }).engine).toBe("sopro");
    });
    withEnv({ TTS_DEBUG_PROVIDER_LOCK: "true", TTS_DISABLE_KOKORO: "false" }, () => {
      expect(sanitizeVoiceProfile({ engine: "sopro" }).engine).toBe("sopro");
    });
  });

  it("keeps a blank Piper speaker blank", () => {
    withEnv({ TTS_DEBUG_PROVIDER_LOCK: "false", TTS_DISABLE_KOKORO: "true" }, () => {
      expect(sanitizeVoiceProfile({ piperSpeaker: null }).piperSpeaker).toBeNull();
      expect(sanitizeVoiceProfile({ piperSpeaker: "" }).piperSpeaker).toBeNull();
      expect(sanitizeVoiceProfile({ piperSpeaker: 0 }).piperSpeaker).toBe(0);
      expect(sanitizeVoiceProfile({ piperSpeaker: 1 }).piperSpeaker).toBe(1);
    });
  });

  it("keeps fish when the debug lock is off and drops it when the lock is on", () => {
    withEnv({ TTS_DEBUG_PROVIDER_LOCK: "false", TTS_DISABLE_KOKORO: "true" }, () => {
      const open = sanitizeVoiceProfile({
        engine: "fish",
        fishReferenceId: "  abc123  ",
        fishModel: " s2.1-pro ",
      });
      expect(open.engine).toBe("fish");
      expect(open.fishReferenceId).toBe("abc123");
      expect(open.fishModel).toBe("s2.1-pro");
      expect(sanitizeVoiceProfile({ engine: "piper" }).fishReferenceId).toBe("");
      const kept = sanitizeVoiceProfile(
        { engine: "piper" },
        { fishReferenceId: "persona-voice", fishModel: "s2.1-pro-free" },
      );
      expect(kept.fishReferenceId).toBe("persona-voice");
      expect(kept.fishModel).toBe("s2.1-pro-free");
      const cleared = sanitizeVoiceProfile(
        { fishReferenceId: "  ", fishModel: "" },
        { fishReferenceId: "persona-voice", fishModel: "s2.1-pro-free" },
      );
      expect(cleared.fishReferenceId).toBe("");
      expect(cleared.fishModel).toBe("");
      const replaced = sanitizeVoiceProfile(
        { fishReferenceId: " next-voice " },
        { fishReferenceId: "persona-voice" },
      );
      expect(replaced.fishReferenceId).toBe("next-voice");
    });
    withEnv({ TTS_DEBUG_PROVIDER_LOCK: "true", TTS_DISABLE_KOKORO: "true" }, () => {
      expect(sanitizeVoiceProfile({ engine: "fish" }).engine).toBe("auto");
    });
  });

  it("defaults SFX gain to full speech playback level while preserving explicit persona gain", () => {
    expect(sanitizeVoiceProfile({}).sfxVolume).toBe(1);
    expect(sanitizeVoiceProfile({ sfxVolume: 0.6 }).sfxVolume).toBe(0.6);
  });

  it("rewrites kokoro to auto while kokoro is disabled", () => {
    withEnv({ TTS_DEBUG_PROVIDER_LOCK: "false", TTS_DISABLE_KOKORO: "true" }, () => {
      expect(sanitizeVoiceProfile({ engine: "kokoro" }).engine).toBe("auto");
    });
  });
});
