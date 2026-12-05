import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getRelevantPersonalityMemory: vi.fn(),
  getRelevantUserMemory: vi.fn(),
  buildUserMemoryPromptSection: vi.fn((facts) => `user:${facts.length}`),
  buildVisualMemoryPromptSection: vi.fn((observations) => `visual:${observations.length}`),
  buildWorkingVisionPromptSection: vi.fn((observations) => `working:${observations.length}`),
}));

vi.mock("../models/memoryModel.js", () => ({
  getRelevantPersonalityMemory: mocks.getRelevantPersonalityMemory,
}));
vi.mock("../models/userMemoryModel.js", () => ({
  getRelevantUserMemory: mocks.getRelevantUserMemory,
}));
vi.mock("../services/userMemoryService.js", () => ({
  buildUserMemoryPromptSection: mocks.buildUserMemoryPromptSection,
}));
vi.mock("../services/visualMemoryService.js", () => ({
  buildVisualMemoryPromptSection: mocks.buildVisualMemoryPromptSection,
  buildWorkingVisionPromptSection: mocks.buildWorkingVisionPromptSection,
}));

const { buildSharedMemoryPromptSections, retrieveTurnMemoryContext } = await import(
  "../services/turnMemoryContextService.js"
);

describe("turn memory context service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getRelevantPersonalityMemory.mockResolvedValue([{ content: "persona fact" }]);
    mocks.getRelevantUserMemory.mockResolvedValue([{ content: "user fact" }]);
  });

  it("retrieves scoped persona and user memories concurrently", async () => {
    const result = await retrieveTurnMemoryContext({
      personalityId: 42,
      userId: 7,
      query: "what do you remember",
    });

    expect(result).toEqual({
      personaMemoryFacts: [{ content: "persona fact" }],
      userMemoryFacts: [{ content: "user fact" }],
    });
    expect(mocks.getRelevantPersonalityMemory).toHaveBeenCalledWith(
      42,
      "what do you remember",
      5,
      { userId: 7 },
    );
    expect(mocks.getRelevantUserMemory).toHaveBeenCalledWith(
      7,
      "what do you remember",
      4,
      { personalityId: 42 },
    );
  });

  it("uses the same graceful degradation policy for either retrieval failure", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.getRelevantPersonalityMemory.mockRejectedValueOnce(new Error("persona store unavailable"));
    mocks.getRelevantUserMemory.mockRejectedValueOnce(new Error("user store unavailable"));

    const result = await retrieveTurnMemoryContext({
      personalityId: 42,
      userId: 7,
      query: "hello",
    });

    expect(result).toEqual({ personaMemoryFacts: [], userMemoryFacts: [] });
    expect(warning).toHaveBeenCalledTimes(2);
    warning.mockRestore();
  });

  it("builds the same normalized memory section set for both channels", () => {
    expect(buildSharedMemoryPromptSections({
      userMemoryFacts: [{}],
      visualObservations: [{ id: "visual" }],
      workingVisionObservations: [{ id: "working" }],
    })).toEqual({
      userMemorySection: "user:1",
      visualMemorySection: "visual:1",
      workingVisionSection: "working:1",
    });
  });
});
