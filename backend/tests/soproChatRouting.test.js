/**
 * Chat routing around the Sopro adapter.
 *
 * The worker is replaced so this file never loads the Sopro model.
 * A thrown Sopro selection must stop before Cartesia.
 */
import path from "node:path";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";

const soproCalls = vi.hoisted(() => ({ count: 0, fail: false }));

vi.mock("../services/soproAdapter.js", async () => {
  const actual = await vi.importActual("../services/soproAdapter.js");
  return {
    ...actual,
    synthesizeSoproOrPiper: async () => {
      soproCalls.count += 1;
      if (soproCalls.fail) {
        const error = new Error("Sopro failed and Piper failed.");
        error.statusCode = 503;
        throw error;
      }
      return {
        buffer: Buffer.from("RIFFmock-audio"),
        contentType: "audio/wav",
        engine: "sopro",
        soproMode: "offline",
      };
    },
  };
});

function createTestWav() {
  const pcm = Buffer.alloc(16);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

const ENV_KEYS = ["TTS_ENGINE", "TTS_DEBUG_PROVIDER_LOCK", "TTS_DISABLE_KOKORO", "SOPRO_CHAT"];

function snapshotEnv() {
  return Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
}

function restoreEnv(previous) {
  for (const key of ENV_KEYS) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
}

describe("generateSpeechAudio sopro chat", () => {
  const id = 990128;
  let previous = {};
  let dir = "";

  afterEach(async () => {
    soproCalls.count = 0;
    soproCalls.fail = false;
    vi.restoreAllMocks();
    restoreEnv(previous);
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("returns the Sopro wav for a chat reply and does not call Cartesia", async () => {
    previous = snapshotEnv();
    process.env.TTS_ENGINE = "auto";
    process.env.TTS_DEBUG_PROVIDER_LOCK = "false";
    process.env.TTS_DISABLE_KOKORO = "true";
    process.env.SOPRO_CHAT = "true";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network should stay unused"));
    const { getVoiceCloneDir } = await import("../services/voiceCloneService.js");
    const { generateSpeechAudio } = await import("../services/ttsService.js");
    dir = getVoiceCloneDir(id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "openvoice-reference.wav"), createTestWav());

    const audio = await generateSpeechAudio({
      personality: { id, moodState: { valence: 0, arousal: 0, dominance: 0 } },
      text: "Hello from chat.",
      voiceProfile: {
        engine: "piper",
        piperModelPath: "piper-test.onnx",
        realismEnabled: false,
      },
      surface: "chat",
    });

    expect(audio.engine).toBe("sopro");
    expect(audio.contentType).toBe("audio/wav");
    expect(audio.buffer.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(soproCalls.count).toBe(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("stops when Sopro and Piper both fail instead of calling Cartesia", async () => {
    previous = snapshotEnv();
    process.env.TTS_ENGINE = "auto";
    process.env.TTS_DEBUG_PROVIDER_LOCK = "false";
    process.env.TTS_DISABLE_KOKORO = "true";
    process.env.SOPRO_CHAT = "true";
    soproCalls.fail = true;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network should stay unused"));
    const { getVoiceCloneDir } = await import("../services/voiceCloneService.js");
    const { generateSpeechAudio } = await import("../services/ttsService.js");
    dir = getVoiceCloneDir(id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "openvoice-reference.wav"), createTestWav());

    await expect(generateSpeechAudio({
      personality: { id, moodState: { valence: 0, arousal: 0, dominance: 0 } },
      text: "This chat line should fail closed.",
      voiceProfile: {
        engine: "piper",
        piperModelPath: "piper-test.onnx",
        realismEnabled: false,
      },
      surface: "chat",
    })).rejects.toThrow(/Sopro failed and Piper failed/);
    expect(soproCalls.count).toBe(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
