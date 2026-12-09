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
      await tracker.measure("personaMemoryRetrieval", async () => "memory");
      tracker.record("moodAdjudication", 12, { invocationCount: 1 });
      tracker.markContextPrepared();
      tracker.markFirstToken();
      tracker.report();
      await flushTurnPerformanceLogs();

      expect(info).toHaveBeenCalledWith("[turn-performance]", expect.objectContaining({
        event: "turn.performance",
        correlationId: expect.stringMatching(/^[a-f0-9]{16}$/),
        channel: "text",
        contextPreparationMs: expect.any(Number),
        timeToFirstTokenMs: expect.any(Number),
        stages: expect.objectContaining({
          personaMemoryRetrieval: expect.objectContaining({ invocationCount: 1 }),
          moodAdjudication: expect.objectContaining({ durationMs: 12, invocationCount: 1 }),
        }),
      }));
      expect((await readFile(logPath, "utf8")).trim().split("\n")).toHaveLength(1);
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
});
