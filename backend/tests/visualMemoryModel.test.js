import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const state = { rows: [], calls: [], nextId: 1 };
  const db = {
    prepare(sql) {
      return {
        run(...params) {
          state.calls.push({ sql, params, method: "run" });
          if (sql.includes("INSERT INTO visual_observations")) {
            const [userId, personalityId, content, modelDraft, sourceModel] = params;
            const row = {
              id: state.nextId++,
              userId,
              personalityId,
              content,
              modelDraft,
              sourceType: "vision_model",
              sourceModel,
              approvedAt: "2026-01-01 00:00:00",
              createdAt: "2026-01-01 00:00:00",
            };
            state.rows.push(row);
            return { lastInsertRowid: row.id, changes: 1 };
          }
          if (sql.includes("DELETE FROM visual_observations")) {
            const [id, userId, personalityId] = params;
            const before = state.rows.length;
            state.rows = state.rows.filter((row) => !(
              row.id === id && row.userId === userId && row.personalityId === personalityId
            ));
            return { changes: before - state.rows.length };
          }
          return { changes: 0 };
        },
        get(...params) {
          state.calls.push({ sql, params, method: "get" });
          const [id, userId, personalityId] = params;
          return state.rows.find((row) => (
            row.id === id && row.userId === userId && row.personalityId === personalityId
          )) || null;
        },
        all(...params) {
          state.calls.push({ sql, params, method: "all" });
          const [userId, personalityId, limit] = params;
          const rows = state.rows
            .filter((row) => row.userId === userId && row.personalityId === personalityId)
            .sort((left, right) => right.id - left.id)
            .slice(0, limit);
          if (sql.includes("SELECT id, content, createdAt")) {
            return rows.map(({ id, content, createdAt }) => ({ id, content, createdAt }));
          }
          return rows;
        },
      };
    },
  };
  return { state, db };
});

vi.mock("../db/db.js", () => ({ default: mocks.db }));

const {
  createApprovedVisualObservation,
  deleteVisualObservation,
  getRelevantVisualObservations,
  listVisualObservations,
} = await import("../models/visualMemoryModel.js");

function create(userId, personalityId, content) {
  return createApprovedVisualObservation({
    userId,
    personalityId,
    modelDraft: `Draft: ${content}`,
    content,
    sourceModel: "ollama/llava",
  });
}

describe("visualMemoryModel", () => {
  beforeEach(() => {
    mocks.state.rows = [];
    mocks.state.calls = [];
    mocks.state.nextId = 1;
  });

  it("persists only approved text with its draft provenance and owner scope", () => {
    const saved = create(7, 42, "A blue mug sits beside the keyboard.");

    expect(saved).toMatchObject({
      userId: 7,
      personalityId: 42,
      content: "A blue mug sits beside the keyboard.",
      modelDraft: "Draft: A blue mug sits beside the keyboard.",
      sourceType: "vision_model",
      sourceModel: "ollama/llava",
    });
    expect(mocks.state.calls[0].sql).toContain("VALUES (?, ?, ?, ?, ?)");
    expect(mocks.state.calls[0].params).toEqual([
      7,
      42,
      "A blue mug sits beside the keyboard.",
      "Draft: A blue mug sits beside the keyboard.",
      "ollama/llava",
    ]);
  });

  it("lists and retrieves observations only for the matching user and persona", () => {
    create(7, 42, "A blue mug sits beside the keyboard.");
    create(7, 43, "A red book is on the shelf.");
    create(8, 42, "A blue lamp is beside the keyboard.");

    expect(listVisualObservations(7, 42).map((item) => item.content)).toEqual([
      "A blue mug sits beside the keyboard.",
    ]);
    expect(getRelevantVisualObservations(7, 42, "What is beside my keyboard?").map((item) => item.id))
      .toEqual([1]);
    expect(getRelevantVisualObservations(7, 43, "What is on my shelf?").map((item) => item.id))
      .toEqual([2]);
    expect(getRelevantVisualObservations(8, 42, "Tell me about the lamp").map((item) => item.id))
      .toEqual([3]);
  });

  it("does not retrieve unrelated observations or delete across an owner boundary", () => {
    create(7, 42, "A blue mug sits beside the keyboard.");

    expect(getRelevantVisualObservations(7, 42, "Tell me about the garden")).toEqual([]);
    expect(deleteVisualObservation(1, 8, 42)).toBe(false);
    expect(listVisualObservations(7, 42)).toHaveLength(1);
    expect(deleteVisualObservation(1, 7, 42)).toBe(true);
    expect(listVisualObservations(7, 42)).toEqual([]);
  });

  it("rejects invalid ids and overlong observations before writing", () => {
    expect(() => createApprovedVisualObservation({
      userId: 0,
      personalityId: 42,
      modelDraft: "A draft.",
      content: "A saved observation.",
    })).toThrow(/Valid user and personality ids/);
    expect(() => createApprovedVisualObservation({
      userId: 7,
      personalityId: 42,
      modelDraft: "A draft.",
      content: "x".repeat(501),
    })).toThrow(/1 to 500 characters/);
    expect(mocks.state.calls).toEqual([]);
  });
});
