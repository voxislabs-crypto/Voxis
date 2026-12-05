import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rows: [] }));

vi.mock("../db/db.js", () => ({
  default: {
    prepare: () => ({ all: () => state.rows }),
  },
}));

vi.mock("../services/llmService.js", () => ({
  generateEmbedding: vi.fn(),
  getEmbeddingModelName: vi.fn(() => ""),
  isEmbeddingConfigured: vi.fn(() => false),
}));

const { getRelevantUserMemory } = await import("../models/userMemoryModel.js");

describe("user memory retrieval", () => {
  beforeEach(() => {
    state.rows = [];
  });

  it("always includes the user's identity among high-priority memories", async () => {
    state.rows = [
      { id: 1, userId: 7, memoryType: "fact", content: "High priority fact one", importance: 10 },
      { id: 2, userId: 7, memoryType: "fact", content: "High priority fact two", importance: 10 },
      { id: 3, userId: 7, memoryType: "identity", content: "User's name is Kai", importance: 10 },
      { id: 4, userId: 7, memoryType: "preference", content: "Likes quiet rooms", importance: 7 },
    ];

    const memories = await getRelevantUserMemory(7, "What is my name?", 4, { personalityId: 42 });

    expect(memories[0]).toMatchObject({
      memoryType: "identity",
      content: "User's name is Kai",
      importance: 10,
    });
    expect(memories).toContainEqual(expect.objectContaining({
      content: "High priority fact one",
    }));
    expect(memories).not.toContainEqual(expect.objectContaining({
      content: "High priority fact two",
    }));
  });
});
