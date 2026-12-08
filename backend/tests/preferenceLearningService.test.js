import { beforeEach, describe, expect, it, vi } from "vitest";

const { upsertUserMemory } = vi.hoisted(() => ({
  upsertUserMemory: vi.fn(),
}));

vi.mock("../models/userMemoryModel.js", () => ({
  upsertUserMemory,
}));

const { storeUserPreferences } = await import("../services/preferenceLearningService.js");

describe("preference learning provenance", () => {
  beforeEach(() => {
    upsertUserMemory.mockReset();
  });

  it("stores inferred preference provenance without claiming an explicit source turn", async () => {
    const result = await storeUserPreferences("user-7", [{
      key: "prefers concise answers",
      value: true,
      confidence: 0.91,
      reasoning: "Repeatedly requested concise responses.",
    }]);

    expect(result).toEqual({ success: true, stored: 1 });
    expect(upsertUserMemory).toHaveBeenCalledWith(
      "user-7",
      expect.stringContaining("User preference: prefers concise answers = true."),
      "preference",
      7,
      expect.objectContaining({ scopeType: "user_global" }),
    );
  });
});
