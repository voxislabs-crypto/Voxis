import { describe, expect, it, vi } from "vitest";
import { createTurnPerformanceTracker } from "../services/turnPerformance.js";

describe("turn performance tracker", () => {
  it("records stage counts and emits context/first-token timings without content", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const tracker = createTurnPerformanceTracker({ turnId: "turn-1", channel: "text" });
      await tracker.measure("personaMemoryRetrieval", async () => "memory");
      tracker.record("moodAdjudication", 12, { invocationCount: 1 });
      tracker.markContextPrepared();
      tracker.markFirstToken();
      tracker.report();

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
    } finally {
      info.mockRestore();
    }
  });
});
