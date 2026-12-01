import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({
  chunkTexts: [],
  failChunkText: "",
}));

vi.mock("../services/piperWorker.js", () => ({
  synthesizePiperLine: vi.fn(async ({ text, outputPath }) => {
    const fsPromises = await import("node:fs/promises");
    const chunkText = String(text || "");
    mockState.chunkTexts.push(chunkText);

    if (mockState.failChunkText && chunkText.includes(mockState.failChunkText)) {
      throw new Error("Piper chunk failed in test.");
    }

    const sampleRate = 16000;
    const pcm = Buffer.alloc(32, 0);
    const header = Buffer.alloc(44);
    header.write("RIFF", 0, "ascii");
    header.writeUInt32LE(36 + pcm.length, 4);
    header.write("WAVE", 8, "ascii");
    header.write("fmt ", 12, "ascii");
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36, "ascii");
    header.writeUInt32LE(pcm.length, 40);
    await fsPromises.writeFile(outputPath, Buffer.concat([header, pcm]));
  }),
}));

import { disableVoiceStage, enableVoiceStage, onVoiceStage } from "../../frontend/src/voice/live-call/voiceTelemetry.js";

describe("Piper chunk lifecycle diagnostics", () => {
  let tempDir = "";
  let collectedEvents = [];
  let unsubscribe = null;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "voxis-piper-chunk-diag-"));
    mockState.chunkTexts = [];
    mockState.failChunkText = "";
    process.env.PIPER_COMMAND = "piper";
    process.env.PIPER_MODEL_PATH = path.join(tempDir, "en_US-lessac-medium.onnx");
    process.env.PIPER_SPEAKER = "";
    process.env.PIPER_TIMEOUT_MS = "90000";
    process.env.TTS_ENGINE = "piper";
    process.env.TTS_DEBUG_PROVIDER_LOCK = "false";
  });

  afterEach(async () => {
    disableVoiceStage();
    if (typeof unsubscribe === "function") {
      unsubscribe();
      unsubscribe = null;
    }
    collectedEvents = [];
    await rm(tempDir, { recursive: true, force: true });
  });

  it("emits ordered chunk lifecycle events for multi-sentence Piper synthesis", async () => {
    const { generateSpeechAudio } = await import("../services/ttsService.js");
    const { synthesizePiperLine } = await import("../services/piperWorker.js");
    const mockedSynthesize = vi.mocked(synthesizePiperLine);

    collectedEvents = [];
    unsubscribe = onVoiceStage((event) => {
      collectedEvents.push(event);
    });
    enableVoiceStage();
    mockState.chunkTexts = [];
    mockState.failChunkText = "";

    const text = "First sentence is short. Second sentence carries a little more words here. Third sentence ends it.";
    const result = await generateSpeechAudio({
      personality: { id: 801, name: "Chunk Persona", moodState: { arousal: 0.2, dominance: 0.5 } },
      text,
      voiceProfile: { engine: "piper", rate: 1, pitch: 1 },
    });

    disableVoiceStage();
    if (typeof unsubscribe === "function") {
      unsubscribe();
      unsubscribe = null;
    }

    expect(result.chunked).toBe(true);
    expect(result.engine).toBe("piper");

    const stages = collectedEvents.map((event) => event.stage);
    expect(stages).toContain("piper.chunk_plan");
    expect(stages).toContain("piper.chunk_start");
    expect(stages).toContain("piper.chunk_complete");
    expect(stages).toContain("piper.assembly_complete");
    expect(stages).toContain("piper.synthesis_complete");
    expect(stages).not.toContain("piper.chunk_error");

    const plan = collectedEvents.find((event) => event.stage === "piper.chunk_plan");
    expect(plan.outcome).toBe("success");
    expect(plan.chunkCount).toBe(3);
    expect(typeof plan.sourceCharCount).toBe("number");
    expect(plan.sourceCharCount).toBeGreaterThan(0);

    const starts = collectedEvents.filter((event) => event.stage === "piper.chunk_start");
    const completes = collectedEvents.filter((event) => event.stage === "piper.chunk_complete");
    expect(starts).toHaveLength(3);
    expect(completes).toHaveLength(3);

    for (let index = 1; index <= 3; index += 1) {
      const start = starts.find((event) => event.chunkIndex === index);
      const complete = completes.find((event) => event.chunkIndex === index);
      expect(start).toBeDefined();
      expect(complete).toBeDefined();
      expect(start.chunkTotal).toBe(3);
      expect(complete.chunkTotal).toBe(3);
      expect(start.outcome).toBe("success");
      expect(complete.outcome).toBe("success");
      expect(typeof complete.durationMs).toBe("number");
      expect(complete.durationMs).toBeGreaterThanOrEqual(0);
    }

    const assembly = collectedEvents.find((event) => event.stage === "piper.assembly_complete");
    expect(assembly.outcome).toBe("success");
    expect(typeof assembly.durationMs).toBe("number");

    const synthesis = collectedEvents.find((event) => event.stage === "piper.synthesis_complete");
    expect(synthesis.outcome).toBe("success");
    expect(synthesis.chunkCount).toBe(3);
    expect(typeof synthesis.durationMs).toBe("number");

    expect(mockedSynthesize).toHaveBeenCalled();
    expect(mockState.chunkTexts).toHaveLength(3);
    expect(String(mockState.chunkTexts[0] || "").trim().length).toBeGreaterThan(0);
    expect(String(mockState.chunkTexts[1] || "").trim().length).toBeGreaterThan(0);
    expect(String(mockState.chunkTexts[2] || "").trim().length).toBeGreaterThan(0);

    const serializedEvents = JSON.stringify(collectedEvents);
    expect(serializedEvents).not.toContain("First sentence");
    expect(serializedEvents).not.toContain("Second sentence");
    expect(serializedEvents).not.toContain("Third sentence");
  });

  it("reports the failing chunk and final failure outcome without swallowing errors", async () => {
    const { generateSpeechAudio } = await import("../services/ttsService.js");

    collectedEvents = [];
    unsubscribe = onVoiceStage((event) => {
      collectedEvents.push(event);
    });
    enableVoiceStage();
    mockState.chunkTexts = [];
    mockState.failChunkText = "Second";

    await expect(
      generateSpeechAudio({
        personality: { id: 802, name: "Chunk Fail Persona", moodState: { arousal: 0.2, dominance: 0.5 } },
        text: "First sentence is short. Second sentence carries a little more words here. Third sentence ends it.",
        voiceProfile: { engine: "piper", rate: 1, pitch: 1 },
      }),
    ).rejects.toMatchObject({
      ttsProvider: "piper",
      ttsProviderCode: "synthesis_failed",
    });

    disableVoiceStage();
    if (typeof unsubscribe === "function") {
      unsubscribe();
      unsubscribe = null;
    }

    const stages = collectedEvents.map((event) => event.stage);
    expect(stages).toContain("piper.chunk_error");
    expect(stages).toContain("piper.synthesis_complete");

    const failedChunk = collectedEvents.find((event) => event.stage === "piper.chunk_error");
    expect(failedChunk.outcome).toBe("failure");
    expect(failedChunk.chunkIndex).toBe(2);
    expect(failedChunk.chunkTotal).toBe(3);
    expect(typeof failedChunk.durationMs).toBe("number");
    expect(failedChunk.durationMs).toBeGreaterThanOrEqual(0);

    const synthesis = collectedEvents.find((event) => event.stage === "piper.synthesis_complete");
    expect(synthesis.outcome).toBe("failure");
    expect(typeof synthesis.durationMs).toBe("number");
  });

  it("emits plan and synthesis completion for single-sentence Piper synthesis", async () => {
    const { generateSpeechAudio } = await import("../services/ttsService.js");

    collectedEvents = [];
    unsubscribe = onVoiceStage((event) => {
      collectedEvents.push(event);
    });
    enableVoiceStage();
    mockState.chunkTexts = [];
    mockState.failChunkText = "";

    const result = await generateSpeechAudio({
      personality: { id: 803, name: "Single Chunk Persona", moodState: { arousal: 0.2, dominance: 0.5 } },
      text: "Just one short sentence for the single chunk check.",
      voiceProfile: { engine: "piper", rate: 1, pitch: 1 },
    });

    disableVoiceStage();
    if (typeof unsubscribe === "function") {
      unsubscribe();
      unsubscribe = null;
    }

    const stages = collectedEvents.map((event) => event.stage);
    expect(stages).toContain("piper.chunk_plan");
    expect(stages).toContain("piper.synthesis_complete");
    expect(stages).not.toContain("piper.chunk_start");
    expect(stages).not.toContain("piper.chunk_complete");

    const plan = collectedEvents.find((event) => event.stage === "piper.chunk_plan");
    expect(plan.outcome).toBe("success");
    expect(plan.chunkCount).toBe(1);

    const synthesis = collectedEvents.find((event) => event.stage === "piper.synthesis_complete");
    expect(synthesis.outcome).toBe("success");
    expect(synthesis.chunkCount).toBe(1);

    expect(result.chunked).toBeUndefined();
  });
});
