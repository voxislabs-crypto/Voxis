import { beforeEach, describe, expect, it, vi } from "vitest";

const { upsertMemoryFact } = vi.hoisted(() => ({
  upsertMemoryFact: vi.fn(),
}));

vi.mock("../models/memoryModel.js", () => ({
  upsertMemoryFact,
}));

const { storeUserPreferences } = await import("../services/preferenceLearningService.js");

describe("preference learning provenance", () => {
  beforeEach(() => {
    upsertMemoryFact.mockReset();
  });

  it("stores inferred preference provenance without claiming an explicit source turn", async () => {
    const result = await storeUserPreferences("user-7", [{
      key: "prefers concise answers",
      value: true,
      confidence: 0.91,
      reasoning: "Repeatedly requested concise responses.",
    }]);

    expect(result).toEqual({ success: true, stored: 1 });
    expect(upsertMemoryFact).toHaveBeenCalledWith(
      0,
      expect.stringContaining("User preference: prefers concise answers = true."),
      "preference",
      7,
      expect.objectContaining({
        sourceType: "preference_learning",
        sourceRef: "",
        evidence: expect.objectContaining({
          preferenceKey: "prefers concise answers",
          confidence: 0.91,
          extractionThreshold: 0.6,
        }),
        metadata: expect.objectContaining({
          origin: "preference_learning",
          provenanceClass: "inferred",
          scope: "system_user_preference",
        }),
        tags: ["preference_learning", "inferred"],
      }),
    );
  });
});
