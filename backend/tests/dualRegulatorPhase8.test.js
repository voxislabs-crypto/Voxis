import { describe, expect, it, vi } from "vitest";

vi.mock("../models/memoryModel.js", () => ({
  upsertMemoryFactWithEmbedding: vi.fn(async () => ({ id: 90 })),
  pruneMemory: vi.fn(),
}));

vi.mock("../services/memoryCandidateService.js", () => ({
  stageMemoryCandidate: vi.fn(() => ({
    ok: true,
    lifecycleStatus: "compatibility_bypassed",
    promotedMemoryId: 90,
  })),
}));

vi.mock("../services/llmService.js", () => ({
  extractMemoryFacts: vi.fn(async () => [
    { content: "User prefers short replies.", memoryType: "preference", importance: 4 },
  ]),
}));

import { createMemoryStore } from "../services/dualRegulatorStore.js";
import { runMemoryReview } from "../services/memoryCouncilService.js";
import { runCognitiveReview } from "../services/cognitiveCouncilService.js";
import { writeExtractedPersonalityMemories } from "../services/personalityMemoryWrite.js";

const NOW = Date.parse("2026-11-29T12:00:00.000Z");

function memory() {
  return {
    id: 11,
    personalityId: 7,
    content: "User prefers short replies.",
    memoryType: "preference",
    importance: 5,
    enabled: 1,
    layer: "working",
    expiresAt: new Date(NOW + (20 * 24 * 60 * 60 * 1000)).toISOString(),
    evidence: {
      recurrenceCount: 2,
      explicitFeedback: 1,
      provenanceCounts: { user_explicit: 2 },
    },
    review: { status: "pending", reviewCount: 0, holdCount: 0 },
    metadata: {},
    createdAt: new Date(NOW - 86_400_000).toISOString(),
  };
}

describe("phase 8 activation gates", () => {
  it("finishes the chat memory write while both councils fail", async () => {
    const store = createMemoryStore([memory()]);
    const before = store.getMemory(11);
    const [memoryResult, cognitiveResult, facts] = await Promise.all([
      runMemoryReview({
        store,
        personalityId: 7,
        candidates: store.listMemories(7),
        now: NOW,
        apply: true,
        llm: async () => {
          throw new Error("memory council down");
        },
      }),
      runCognitiveReview({
        store,
        personalityId: 7,
        now: NOW,
        apply: true,
        allowedSubjects: ["short replies"],
        bundle: { tendencies: ["short replies"] },
        llm: async () => {
          throw new Error("cognitive council down");
        },
      }),
      writeExtractedPersonalityMemories({
        personality: { id: 7, name: "Ara" },
        personalityId: 7,
        userId: 7,
        userMessage: "Keep it short.",
        assistantReply: "Yes.",
        existingFacts: [],
      }),
    ]);

    expect(memoryResult.ok).toBe(false);
    expect(memoryResult.error).toBe("llm_failed");
    expect(cognitiveResult.ok).toBe(false);
    expect(cognitiveResult.error).toBe("llm_failed");
    expect(facts).toEqual([
      { content: "User prefers short replies.", memoryType: "preference", importance: 4 },
    ]);
    expect(store.getMemory(11).layer).toBe(before.layer);
    expect(store.getMemory(11).content).toBe(before.content);
    expect(store.listInfluences()).toHaveLength(0);
  });
});
