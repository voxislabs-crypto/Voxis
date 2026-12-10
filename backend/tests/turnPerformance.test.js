import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTurnPerformanceTracker,
  flushTurnPerformanceLogs,
} from "../services/turnPerformance.js";

describe("turn performance tracker", () => {
  const originalLogPath = process.env.VOXIS_TURN_PERFORMANCE_LOG_PATH;
  let tempDirectory;
  let logPath;

  beforeEach(async () => {
    tempDirectory = await mkdtemp(join(tmpdir(), "voxis-turn-performance-"));
    logPath = join(tempDirectory, "turn-performance.jsonl");
    process.env.VOXIS_TURN_PERFORMANCE_LOG_PATH = logPath;
  });

  afterEach(async () => {
    if (originalLogPath === undefined) {
      delete process.env.VOXIS_TURN_PERFORMANCE_LOG_PATH;
    } else {
      process.env.VOXIS_TURN_PERFORMANCE_LOG_PATH = originalLogPath;
    }
    if (tempDirectory) {
      await rm(tempDirectory, { recursive: true, force: true });
      tempDirectory = null;
    }
  });

  it("records stage counts and emits context/first-token timings without content", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const tracker = createTurnPerformanceTracker({ turnId: "turn-1", channel: "text" });
      tracker.setIdentity({ id: 24, name: "Dark Ara" });
      tracker.recordRequestContext({
        messages: [
          { role: "system", content: "private prompt secret" },
          { role: "user", content: "private user message" },
        ],
        historyCount: 3,
        personaMemoryCount: 5,
        userMemoryCount: 2,
        sharedMemoryMessageCount: 1,
        personaPromptChars: 20,
        injectedMemoryCount: 4,
      });
      await tracker.measure("personaMemoryRetrieval", async () => "memory");
      const syncResult = tracker.measureSync("promptAssembly", () => "assembled");
      expect(syncResult).toBe("assembled");
      tracker.record("moodAdjudication", 12, { invocationCount: 1 });
      tracker.recordProviderAttempt({
        provider: "openai",
        model: "model-primary",
        attempt: 1,
        outcome: "success",
        requestPreparationMs: 2,
        requestToHeadersMs: 120,
        headersToFirstChunkMs: 840,
        requestToFirstContentMs: 960,
        streamReadWaitMs: 910,
        tokenCallbackMs: 4,
        interTokenGapTotalMs: 2300,
        interTokenGapMaxMs: 500,
        totalMs: 4200,
      });
      tracker.markContextPrepared();
      tracker.markFirstToken();
      tracker.report();
      await flushTurnPerformanceLogs();

      expect(info).toHaveBeenCalledWith("[turn-performance]", expect.objectContaining({
        event: "turn.performance",
        correlationId: expect.stringMatching(/^[a-f0-9]{16}$/),
        channel: "text",
        personaId: 24,
        personaName: "Dark Ara",
        requestContext: expect.objectContaining({
          messageCount: 2,
          historyCount: 3,
          personaMemoryCount: 5,
          userMemoryCount: 2,
          sharedMemoryMessageCount: 1,
          injectedMemoryCount: 4,
          roleStats: expect.objectContaining({
            system: { count: 1, chars: 21 },
            user: { count: 1, chars: 20 },
          }),
        }),
        contextPreparationMs: expect.any(Number),
        timeToFirstTokenMs: expect.any(Number),
        providerAttempts: [expect.objectContaining({
          provider: "openai",
          model: "model-primary",
          requestToHeadersMs: 120,
          headersToFirstChunkMs: 840,
          requestToFirstContentMs: 960,
          totalMs: 4200,
        })],
        stages: expect.objectContaining({
          personaMemoryRetrieval: expect.objectContaining({ invocationCount: 1 }),
          promptAssembly: expect.objectContaining({ invocationCount: 1 }),
          moodAdjudication: expect.objectContaining({ durationMs: 12, invocationCount: 1 }),
        }),
      }));
      const persisted = (await readFile(logPath, "utf8")).trim();
      expect(persisted.split("\n")).toHaveLength(1);
      expect(persisted).not.toContain("private prompt secret");
      expect(persisted).not.toContain("private user message");
    } finally {
      info.mockRestore();
    }
  });

  it("persists structured events without conversation content", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const tracker = createTurnPerformanceTracker({ turnId: "private-turn-id", channel: "voice" });
      tracker.record("personaPreferencesRetrieval", 14, { invocationCount: 1 });
      tracker.report("success");
      await flushTurnPerformanceLogs();

      const lines = (await readFile(logPath, "utf8")).trim().split("\n");
      expect(lines).toHaveLength(1);
      const event = JSON.parse(lines[0]);
      expect(event).toEqual(expect.objectContaining({
        event: "turn.performance",
        channel: "voice",
        outcome: "success",
        writtenAt: expect.any(String),
        stages: {
          personaPreferencesRetrieval: {
            durationMs: 14,
            invocationCount: 1,
            failures: 0,
          },
        },
      }));
      expect(lines[0]).not.toContain("private-turn-id");
      expect(lines[0]).not.toContain("conversation");
    } finally {
      info.mockRestore();
    }
  });

  it("records voice pipeline offsets without reply text", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const tracker = createTurnPerformanceTracker({ turnId: "live-call-turn-abc", channel: "voice" });
      tracker.recordVoicePipeline({
        batchSpeech: true,
        ttsEngine: "fish",
        model: "meta/muse-ember-1.1:free",
        segmentCount: 1,
        cancelReason: null,
        llmDispatchOffsetMs: 12,
        firstTokenOffsetMs: 5803,
        firstSpeechSegmentOffsetMs: 9100,
        firstTtsDispatchOffsetMs: 9104,
        firstTtsCompleteOffsetMs: 12100,
        firstAudioDeliveryOffsetMs: 12120,
        turnCompleteOffsetMs: 12140,
        segmentGapMs: [],
        text: "private spoken reply",
      });
      tracker.report("success");
      await flushTurnPerformanceLogs();

      const event = JSON.parse((await readFile(logPath, "utf8")).trim());
      expect(event.voicePipeline).toEqual({
        batchSpeech: true,
        ttsEngine: "fish",
        model: "meta/muse-ember-1.1:free",
        segmentCount: 1,
        cancelReason: null,
        llmDispatchOffsetMs: 12,
        firstTokenOffsetMs: 5803,
        firstSpeechSegmentOffsetMs: 9100,
        firstTtsDispatchOffsetMs: 9104,
        firstTtsCompleteOffsetMs: 12100,
        firstAudioDeliveryOffsetMs: 12120,
        turnCompleteOffsetMs: 12140,
        segmentGapMs: [],
      });
      expect(event.correlationId).toMatch(/^[a-f0-9]{16}$/);
      expect(JSON.stringify(event)).not.toContain("private spoken reply");
      expect(JSON.stringify(event)).not.toContain("live-call-turn-abc");
    } finally {
      info.mockRestore();
    }
  });
});
