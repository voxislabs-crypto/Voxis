import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTurnPerformanceTracker } from "../services/turnPerformance.js";

const mocks = vi.hoisted(() => ({
  getRelevantPersonalityMemory: vi.fn(),
  recordPersonalityMemoryRetrievalAudit: vi.fn(),
  recordPersonalityMemoryRetrievalAudit: vi.fn(),
  getRelevantUserMemory: vi.fn(),
  getPersonaPreferences: vi.fn(() => [{ prefType: "loves", content: "astronomy" }]),
  searchRawChatHistory: vi.fn(),
  shouldRetrieveVisualMemory: vi.fn(() => true),
  shouldRetrieveLongTermMemory: vi.fn((query) => /remember|recall|call me|my preferences|my project/i.test(String(query || ""))),
  retrieveVisualObservations: vi.fn(),
  retrieveRelevantWorkingVisionObservations: vi.fn(),
  selectTargetedVisionQuestion: vi.fn(() => "What is that object?"),
  buildUserMemoryPromptSection: vi.fn((facts) => `user:${facts.length}`),
  buildVisualMemoryPromptSection: vi.fn((observations) => `visual:${observations.length}`),
  buildWorkingVisionPromptSection: vi.fn((observations) => `working:${observations.length}`),
  buildPersonaPreferencesPromptSection: vi.fn((preferences) => `persona-preferences:${preferences.length}`),
  buildUserEmotionalProfileSection: vi.fn((facts) => `user-emotional:${facts.length}`),
}));

vi.mock("../models/memoryModel.js", () => ({
  getRelevantPersonalityMemory: mocks.getRelevantPersonalityMemory,
  recordPersonalityMemoryRetrievalAudit: mocks.recordPersonalityMemoryRetrievalAudit,
}));
vi.mock("../models/userMemoryModel.js", () => ({
  getRelevantUserMemory: mocks.getRelevantUserMemory,
}));
vi.mock("../models/preferencesModel.js", () => ({
  getPersonaPreferences: mocks.getPersonaPreferences,
}));
vi.mock("../models/chatModel.js", () => ({
  searchRawChatHistory: mocks.searchRawChatHistory,
}));
vi.mock("../services/retrievalIntentService.js", () => ({
  shouldRetrieveVisualMemory: mocks.shouldRetrieveVisualMemory,
  shouldRetrieveLongTermMemory: mocks.shouldRetrieveLongTermMemory,
}));
vi.mock("../services/userMemoryService.js", () => ({
  buildUserMemoryPromptSection: mocks.buildUserMemoryPromptSection,
}));
vi.mock("../services/visualMemoryService.js", () => ({
  buildVisualMemoryPromptSection: mocks.buildVisualMemoryPromptSection,
  buildWorkingVisionPromptSection: mocks.buildWorkingVisionPromptSection,
  retrieveVisualObservations: mocks.retrieveVisualObservations,
  retrieveRelevantWorkingVisionObservations: mocks.retrieveRelevantWorkingVisionObservations,
  selectTargetedVisionQuestion: mocks.selectTargetedVisionQuestion,
}));
vi.mock("../services/preferencesService.js", () => ({
  buildPersonaPreferencesPromptSection: mocks.buildPersonaPreferencesPromptSection,
  buildUserEmotionalProfileSection: mocks.buildUserEmotionalProfileSection,
}));

const {
  buildSharedMemoryPromptMessages,
  buildSharedMemoryPromptSections,
  prepareSharedTurnContext,
  retrieveTurnMemoryContext,
} = await import(
  "../services/turnMemoryContextService.js"
);

describe("turn memory context service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getRelevantPersonalityMemory.mockResolvedValue([{ content: "persona fact" }]);
    mocks.getRelevantUserMemory.mockResolvedValue([{ content: "user fact" }]);
    mocks.searchRawChatHistory.mockResolvedValue([{ content: "recalled fact" }]);
    mocks.retrieveVisualObservations.mockResolvedValue([{ id: "visual" }]);
    mocks.retrieveRelevantWorkingVisionObservations.mockReturnValue([{ id: "working" }]);
    mocks.shouldRetrieveVisualMemory.mockReturnValue(true);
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

  it("builds the same normalized memory messages for both channels", () => {
    const sections = buildSharedMemoryPromptSections({
      userMemoryFacts: [{}],
      visualObservations: [{ id: "visual" }],
      workingVisionObservations: [{ id: "working" }],
      personaPreferences: [{}],
    });
    expect(buildSharedMemoryPromptMessages(sections)).toEqual([
      { role: "system", content: "user:1" },
      { role: "system", content: "visual:1" },
      { role: "system", content: "working:1" },
      { role: "system", content: "persona-preferences:1" },
      { role: "system", content: "user-emotional:1" },
    ]);
    expect(sections).toEqual({
      userMemorySection: "user:1",
      visualMemorySection: "visual:1",
      workingVisionSection: "working:1",
      personaPreferencesSection: "persona-preferences:1",
      userEmotionalProfileSection: "user-emotional:1",
    });
  });

  it("orchestrates scoped retrieval, relevance gates, shared sections, and raw recall", async () => {
      const turnPerformance = { measure: (_stage, operation) => operation(), record: vi.fn() };
      const context = await prepareSharedTurnContext({
        personality: { goals: ["learn astronomy"] },
        personalityId: 42,
        userId: 7,
        query: "Do you remember the photo from last time?",
        visionFrames: ["frame"],
        turnPerformance,
      });

      expect(mocks.searchRawChatHistory).toHaveBeenCalledWith(
        42,
        7,
        "Do you remember the photo from last time?",
        3,
      );
      expect(mocks.retrieveVisualObservations).toHaveBeenCalledWith(
        7,
        42,
        "Do you remember the photo from last time?",
        3,
      );
      expect(mocks.retrieveRelevantWorkingVisionObservations).toHaveBeenCalledWith(
        7,
        42,
        expect.objectContaining({
          currentTopics: "Do you remember the photo from last time?",
          goals: ["learn astronomy"],
          memoryFacts: [{ content: "persona fact" }],
        }),
      );
      expect(context).toMatchObject({
        personaMemoryFacts: [{ content: "persona fact" }],
        userMemoryFacts: [{ content: "user fact" }],
        visualObservations: [{ id: "visual" }],
        rawHistoryTurns: [{ content: "recalled fact" }],
        workingVisionObservations: [{ id: "working" }],
        targetedVisionQuestion: "What is that object?",
      });
      expect(context.sharedMemoryPromptMessages).toHaveLength(5);
      expect(context.rawHistoryPromptSection).toContain("recalled fact");
  });

  it("skips raw and visual retrieval for a general query and records skipped stages", async () => {
      mocks.shouldRetrieveVisualMemory.mockReturnValue(false);
      const turnPerformance = { measure: (_stage, operation) => operation(), record: vi.fn() };
      const context = await prepareSharedTurnContext({
        personality: { goals: [] },
        personalityId: 42,
        userId: 7,
        query: "What is the boiling point of water?",
        turnPerformance,
      });

      expect(mocks.searchRawChatHistory).not.toHaveBeenCalled();
      expect(mocks.retrieveVisualObservations).not.toHaveBeenCalled();
      expect(context.shouldLoadMemory).toBe(false);
      expect(context.shouldLoadWorkingVision).toBe(false);
      expect(mocks.getRelevantPersonalityMemory).not.toHaveBeenCalled();
      expect(mocks.getRelevantUserMemory).not.toHaveBeenCalled();
      expect(mocks.getPersonaPreferences).toHaveBeenCalledWith(42, { userId: 7 });
      expect(context.sharedMemoryPromptMessages).toHaveLength(5);
      expect(context.sharedMemorySections.personaPreferencesSection).toBe("persona-preferences:1");
      expect(context.shouldLoadRawHistory).toBe(false);
      expect(context.shouldLoadVisualMemory).toBe(false);
      expect(turnPerformance.record).toHaveBeenCalledWith(
        "rawHistoryRetrieval",
        0,
        { invocationCount: 0 },
      );
      expect(turnPerformance.record).toHaveBeenCalledWith(
        "visualMemoryRetrieval",
        0,
        { invocationCount: 0 },
      );
  });

  it("provides identical persona preference context to text and voice for the same turn", async () => {
    mocks.shouldRetrieveVisualMemory.mockReturnValue(false);
    const input = {
      personality: { goals: [] },
      personalityId: 42,
      userId: 7,
      query: "I want to preserve your identity while changing how you express yourself. How do you interpret that?",
    };

    const textContext = await prepareSharedTurnContext({
      ...input,
      turnId: "text-preference-parity",
      source: "text",
    });
    const voiceContext = await prepareSharedTurnContext({
      ...input,
      turnId: "voice-preference-parity",
      source: "voice",
    });

    expect(textContext.personaPreferences).toEqual(voiceContext.personaPreferences);
    expect(textContext.sharedMemorySections.personaPreferencesSection)
      .toBe(voiceContext.sharedMemorySections.personaPreferencesSection);
    expect(textContext.sharedMemoryPromptMessages)
      .toEqual(voiceContext.sharedMemoryPromptMessages);
    expect(mocks.getPersonaPreferences).toHaveBeenNthCalledWith(1, 42, { userId: 7 });
    expect(mocks.getPersonaPreferences).toHaveBeenNthCalledWith(2, 42, { userId: 7 });
  });

  it("records retrieval duration and invocation counts for active and skipped stages", async () => {
    const activeTracker = createTurnPerformanceTracker({
      turnId: "turn-retrieval-active",
      channel: "text",
    });
    await prepareSharedTurnContext({
      turnId: "turn-retrieval-active",
      source: "text",
      personality: { goals: ["learn astronomy"] },
      personalityId: 42,
      userId: 7,
      query: "Do you remember the photo from last time?",
      visionFrames: ["frame"],
      turnPerformance: activeTracker,
    });

    const activeStages = activeTracker.snapshot().stages;
    for (const stage of [
      "personaMemoryRetrieval",
      "userMemoryRetrieval",
      "visualMemoryRetrieval",
      "rawHistoryRetrieval",
      "workingVisionRetrieval",
      "personaPreferencesRetrieval",
    ]) {
      expect(activeStages[stage]).toMatchObject({
        invocationCount: 1,
        failures: 0,
      });
      expect(activeStages[stage].durationMs).toBeGreaterThanOrEqual(0);
    }

    mocks.shouldRetrieveVisualMemory.mockReturnValue(false);
    const skippedTracker = createTurnPerformanceTracker({
      turnId: "turn-retrieval-skipped",
      channel: "text",
    });
    await prepareSharedTurnContext({
      turnId: "turn-retrieval-skipped",
      source: "text",
      personality: { goals: [] },
      personalityId: 42,
      userId: 7,
      query: "What is the boiling point of water?",
      turnPerformance: skippedTracker,
    });

    const skippedStages = skippedTracker.snapshot().stages;
    for (const stage of [
      "personaMemoryRetrieval",
      "userMemoryRetrieval",
      "visualMemoryRetrieval",
      "rawHistoryRetrieval",
      "workingVisionRetrieval",
    ]) {
      expect(skippedStages[stage]).toMatchObject({
        durationMs: 0,
        invocationCount: 0,
        failures: 0,
      });
    }
    expect(skippedStages.personaPreferencesRetrieval).toMatchObject({
      invocationCount: 1,
      failures: 0,
    });
  });

  it("preserves measured persona preference retrieval when preferences are supplied", async () => {
    const tracker = createTurnPerformanceTracker({
      turnId: "turn-preferences-premeasured",
      channel: "text",
    });
    const preferences = [{ prefType: "loves", content: "astronomy" }];
    await tracker.measure("personaPreferencesRetrieval", () => preferences);

    await prepareSharedTurnContext({
      personality: { goals: [] },
      personalityId: 42,
      userId: 7,
      query: "What is the boiling point of water?",
      turnPerformance: tracker,
      personaPreferences: preferences,
    });

    expect(tracker.snapshot().stages.personaPreferencesRetrieval).toMatchObject({
      invocationCount: 1,
      failures: 0,
    });
  });

  it("resolves current-turn identity and filters conflicting identity memories", async () => {
    mocks.getRelevantUserMemory.mockResolvedValue([
      { memoryType: "identity", content: "User's name is Morgan" },
      { memoryType: "preference", content: "User likes concise replies" },
    ]);

    const context = await prepareSharedTurnContext({
      personalityId: 42,
      userId: 7,
      query: "Actually, call me Jordan.",
      profileDisplayName: "Alex",
    });

    expect(context.userName).toBe("Jordan");
    expect(context.userIdentitySource).toBe("current_turn");
    expect(context.userMemoryFacts).toEqual([
      { memoryType: "preference", content: "User likes concise replies" },
    ]);
  });
});
