import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const state = {
    calls: [],
    userId: 7,
    personalityId: 42,
    recordJson: JSON.stringify({
      observationId: "vision-1",
      sourceType: "vision",
      sceneSummary: "A blue mug.",
      relevance: { score: 0, reason: null, matchedOpenLoops: [], matchedMemoryIds: [] },
    }),
    relevanceScore: 0,
    relevanceReason: null,
  };
  const db = {
    prepare(sql) {
      return {
        get(...params) {
          state.calls.push({ sql, params, method: "get" });
          const [id, userId, personalityId] = params;
          if (id !== "vision-1" || userId !== state.userId || personalityId !== state.personalityId) {
            return undefined;
          }
          return {
            id,
            userId,
            personalityId,
            mediaId: "media-1",
            sourceType: "vision",
            tier: "working",
            changeType: "new",
            sceneSummary: "A blue mug.",
            recordJson: state.recordJson,
            relevanceScore: state.relevanceScore,
            relevanceReason: state.relevanceReason,
            createdAt: "2026-12-02T00:00:00.000Z",
            expiresAt: "2026-12-02T01:00:00.000Z",
          };
        },
        run(...params) {
          state.calls.push({ sql, params, method: "run" });
          [state.relevanceScore, state.relevanceReason, state.recordJson] = params;
          return { changes: 1 };
        },
      };
    },
  };
  return { db, state };
});

vi.mock("../db/db.js", () => ({ default: mocks.db }));

const { setVisionObservationRelevance } = await import("../models/visionObservationModel.js");

describe("visionObservationModel", () => {
  beforeEach(() => {
    mocks.state.calls = [];
    mocks.state.relevanceScore = 0;
    mocks.state.relevanceReason = null;
    mocks.state.recordJson = JSON.stringify({
      observationId: "vision-1",
      sourceType: "vision",
      sceneSummary: "A blue mug.",
      relevance: { score: 0, reason: null, matchedOpenLoops: [], matchedMemoryIds: [] },
    });
  });

  it("persists application relevance under the observation owner scope", () => {
    const updated = setVisionObservationRelevance("vision-1", 7, 42, {
      score: 0.75,
      reason: "Matched current topic terms: mug",
      matchedOpenLoops: [],
      matchedMemoryIds: [],
    });

    expect(updated.record.relevance).toEqual({
      score: 0.75,
      reason: "Matched current topic terms: mug",
      matchedOpenLoops: [],
      matchedMemoryIds: [],
    });
    expect(mocks.state.calls.at(-1)).toMatchObject({
      method: "run",
      sql: expect.stringContaining("WHERE id = ? AND userId = ? AND personalityId = ?"),
      params: [
        0.75,
        "Matched current topic terms: mug",
        expect.any(String),
        "vision-1",
        7,
        42,
      ],
    });
  });

  it("does not update an observation outside the owner scope", () => {
    expect(setVisionObservationRelevance("vision-1", 8, 42, { score: 0.9 })).toBeNull();
    expect(mocks.state.calls).toHaveLength(1);
    expect(mocks.state.calls[0].method).toBe("get");
  });
});
