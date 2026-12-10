import "./setupDatabase.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockWriteMemories = vi.fn();
const mockExtractPreferences = vi.fn();
const mockUpsertPreference = vi.fn();
const mockPrunePreferences = vi.fn();

vi.mock("../services/personalityMemoryWrite.js", () => ({
  writeExtractedPersonalityMemories: (...args) => mockWriteMemories(...args),
}));

vi.mock("../services/preferencesService.js", () => ({
  extractPersonaPreferencesFromConversation: (...args) => mockExtractPreferences(...args),
}));

vi.mock("../models/preferencesModel.js", () => ({
  upsertPersonaPreference: (...args) => mockUpsertPreference(...args),
  prunePersonaPreferences: (...args) => mockPrunePreferences(...args),
}));

const { default: db } = await import("../db/db.js");
const {
  enqueuePostTurnLearningJob,
  runPostTurnLearningQueueBatch,
} = await import("../services/postTurnLearningQueue.js");

describe("post-turn learning queue", () => {
  beforeEach(() => {
    db.prepare("DELETE FROM post_turn_learning_jobs").run();
    mockWriteMemories.mockReset().mockResolvedValue([]);
    mockExtractPreferences.mockReset().mockResolvedValue([]);
    mockUpsertPreference.mockReset();
    mockPrunePreferences.mockReset();
  });

  it("persists jobs and deduplicates the same turn/task", () => {
    const payload = {
      personality: { id: 23, name: "Ara" },
      personalityId: 23,
      userId: 7,
      userMessage: "I like astronomy",
      assistantReply: "Noted.",
    };

    const first = enqueuePostTurnLearningJob({
      taskType: "personality_memory",
      turnId: "turn-queue-1",
      payload,
    });
    const second = enqueuePostTurnLearningJob({
      taskType: "personality_memory",
      turnId: "turn-queue-1",
      payload,
    });

    expect(first.jobId).toBeGreaterThan(0);
    expect(second.jobId).toBe(first.jobId);
    expect(second.duplicate).toBe(true);
    expect(db.prepare("SELECT COUNT(*) AS count FROM post_turn_learning_jobs").get().count).toBe(1);
    expect(db.prepare("SELECT status FROM post_turn_learning_jobs WHERE id = ?").get(first.jobId).status).toBe("queued");
  });

  it("processes memory and preference jobs outside the request path", async () => {
    enqueuePostTurnLearningJob({
      taskType: "personality_memory",
      turnId: "turn-queue-memory",
      payload: {
        personality: { id: 23, name: "Ara" },
        personalityId: 23,
        userId: 7,
        userMessage: "I like astronomy",
        assistantReply: "Noted.",
      },
    });
    enqueuePostTurnLearningJob({
      taskType: "persona_preferences",
      turnId: "turn-queue-preferences",
      payload: {
        personality: { id: 23, name: "Ara" },
        personalityId: 23,
        userId: 7,
        userMessage: "I love astronomy",
        assistantReply: "That's fascinating.",
        existingPreferences: [],
      },
    });
    mockExtractPreferences.mockResolvedValue([
      { prefType: "likes", content: "astronomy", importance: 8 },
    ]);

    const result = await runPostTurnLearningQueueBatch();

    expect(result).toEqual({ skipped: false, processed: 2 });
    expect(mockWriteMemories).toHaveBeenCalledTimes(1);
    expect(mockExtractPreferences).toHaveBeenCalledTimes(1);
    expect(mockUpsertPreference).toHaveBeenCalledWith(
      23,
      "likes",
      "astronomy",
      8,
      "learned",
      { userId: 7 },
    );
    expect(mockPrunePreferences).toHaveBeenCalledWith(23, 80, { userId: 7 });

    const rows = db.prepare("SELECT taskType, status, payload FROM post_turn_learning_jobs ORDER BY id").all();
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.status === "completed" && row.payload === "{}")).toBe(true);
  });

  it("marks an exhausted abandoned lease as failed instead of retrying forever", async () => {
    const now = new Date(Date.now() - 10 * 60_000).toISOString();
    db.prepare(`
      INSERT INTO post_turn_learning_jobs
        (idempotencyKey, taskType, payload, status, attempts, maxAttempts, availableAt, lockedAt, createdAt, updatedAt)
      VALUES ('stale:personality_memory', 'personality_memory', '{}', 'running', 4, 4, ?, ?, ?, ?)
    `).run(now, now, now, now);

    const result = await runPostTurnLearningQueueBatch();
    const row = db.prepare("SELECT status, payload, lastError FROM post_turn_learning_jobs WHERE idempotencyKey = ?")
      .get("stale:personality_memory");

    expect(result).toEqual({ skipped: false, processed: 0 });
    expect(row.status).toBe("failed");
    expect(row.payload).toBe("{}");
    expect(row.lastError).toContain("lease expired");
  });
});
