import { beforeEach, describe, expect, it, vi } from "vitest";

const extractMemoryFacts = vi.fn();
const upsertMemoryFactWithEmbedding = vi.fn();
const pruneMemory = vi.fn();
const stageMemoryCandidate = vi.fn(() => ({ lifecycleStatus: "pending" }));

vi.mock("../services/llmService.js", () => ({
  extractMemoryFacts,
}));

vi.mock("../models/memoryModel.js", () => ({
  upsertMemoryFactWithEmbedding,
  pruneMemory,
}));

vi.mock("../services/memoryCandidateService.js", () => ({
  stageMemoryCandidate,
}));

const { writeExtractedPersonalityMemories } = await import("../services/personalityMemoryWrite.js");

describe("writeExtractedPersonalityMemories", () => {
  beforeEach(() => {
    extractMemoryFacts.mockReset();
    upsertMemoryFactWithEmbedding.mockReset();
    pruneMemory.mockReset();
    upsertMemoryFactWithEmbedding.mockResolvedValue(1);
    stageMemoryCandidate.mockReset();
    stageMemoryCandidate.mockReturnValue({ lifecycleStatus: "pending" });
  });

  it("stages inferred extracted facts without pruning durable memory", async () => {
    extractMemoryFacts.mockResolvedValue([
      { content: "likes rain", memoryType: "user_pref", importance: 6 },
    ]);

    const facts = await writeExtractedPersonalityMemories({
      personality: { id: 7, name: "Ara" },
      personalityId: 7,
      userId: 7,
      userMessage: "I like rain",
      assistantReply: "Noted.",
      existingFacts: [],
    });

    expect(extractMemoryFacts).toHaveBeenCalledWith({
      personality: { id: 7, name: "Ara" },
      recentMessages: [
        { role: "user", content: "I like rain" },
        { role: "assistant", content: "Noted." },
      ],
      existingFacts: [],
    });
    expect(stageMemoryCandidate).toHaveBeenCalledWith(expect.objectContaining({
      targetType: "personality",
      targetId: 7,
      content: "likes rain",
      memoryType: "user_pref",
      importance: 6,
      sourceModality: "text",
      scopeType: "persona_user",
      scopePersonalityId: 7,
      scopeUserId: 7,
    }));
    expect(stageMemoryCandidate).toHaveBeenCalledWith(expect.objectContaining({ provenanceClass: "inferred" }));
    expect(pruneMemory).not.toHaveBeenCalled();
    expect(facts).toHaveLength(1);
  });

  it("preserves voice turn provenance through the same extraction and staging path", async () => {
    extractMemoryFacts.mockResolvedValue([
      { content: "likes rain", memoryType: "user_pref", importance: 6 },
    ]);

    await writeExtractedPersonalityMemories({
      personality: { id: 7, name: "Ara" },
      personalityId: 7,
      userId: 7,
      userMessage: "I like rain",
      assistantReply: "Noted.",
      existingFacts: [],
      sourceModality: "voice",
      sourceTurnId: "voice-turn-42",
      sourceOccurredAt: "2026-12-08T17:00:00.000Z",
    });

    expect(stageMemoryCandidate).toHaveBeenCalledWith(expect.objectContaining({
      sourceModality: "voice",
      sourceTurnId: "voice-turn-42",
      sourceOccurredAt: "2026-12-08T17:00:00.000Z",
      provenanceClass: "inferred",
      scopeType: "persona_user",
      scopeUserId: 7,
      scopePersonalityId: 7,
    }));
    expect(pruneMemory).not.toHaveBeenCalled();
  });

  it("does not prune when nothing new was extracted", async () => {
    extractMemoryFacts.mockResolvedValue([]);

    await writeExtractedPersonalityMemories({
      personality: { name: "Ara" },
      personalityId: 7,
      userMessage: "hi",
      assistantReply: "hey",
    });

    expect(upsertMemoryFactWithEmbedding).not.toHaveBeenCalled();
    expect(pruneMemory).not.toHaveBeenCalled();
  });
});
