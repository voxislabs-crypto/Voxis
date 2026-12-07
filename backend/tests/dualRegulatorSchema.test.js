import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { applyDualRegulatorSchema } from "../services/dualRegulatorSchema.js";
import { createSqliteStore } from "../services/dualRegulatorStore.js";

function freshDatabase() {
  const database = new Database(":memory:");
  database.exec(`
    CREATE TABLE personality_memory (
      id INTEGER PRIMARY KEY,
      personalityId INTEGER NOT NULL,
      memoryType TEXT NOT NULL DEFAULT 'note',
      content TEXT NOT NULL,
      importance INTEGER NOT NULL DEFAULT 5,
      createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      lastAccessedAt TEXT,
      accessCount INTEGER NOT NULL DEFAULT 0,
      embedding TEXT NOT NULL DEFAULT '',
      embeddingModel TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1
    )
  `);
  return database;
}

describe("dual regulator schema", () => {
  it("adds governance columns to an existing memory table without demoting anchors", () => {
    const database = freshDatabase();
    database.prepare(
      `INSERT INTO personality_memory (personalityId, memoryType, content, importance)
       VALUES (3, 'note', 'anchor fact', 9)`,
    ).run();

    applyDualRegulatorSchema(database);
    applyDualRegulatorSchema(database);

    const columns = database.prepare(`PRAGMA table_info(personality_memory)`).all().map((column) => column.name);
    expect(columns).toEqual(expect.arrayContaining([
      "layer",
      "expiresAt",
      "sourceType",
      "sourceRef",
      "evidenceJson",
      "reviewJson",
      "supersededBy",
      "tagsJson",
      "metadataJson",
    ]));

    const row = database.prepare(`SELECT importance, layer, content FROM personality_memory`).get();
    expect(row.importance).toBe(9);
    expect(row.layer).toBe("working");
    expect(row.content).toBe("anchor fact");
  });

  it("round-trips a shadow review and decision", () => {
    const database = freshDatabase();
    database.prepare(
      `INSERT INTO personality_memory (personalityId, memoryType, content, importance)
       VALUES (3, 'note', 'hello', 5)`,
    ).run();
    const store = createSqliteStore(database);
    const memory = store.listMemories(3)[0];

    store.insertReview({
      reviewId: "review-1",
      personalityId: 3,
      createdAt: "2026-11-29T12:00:00.000Z",
      rubricVersion: "1.0",
      candidateCount: 1,
      status: "completed",
      inputDigest: "abc",
      outputJson: "{}",
      error: null,
      shadow: 1,
    });
    store.insertDecision({
      decisionId: "decision-1",
      reviewId: "review-1",
      memoryId: String(memory.id),
      personalityId: 3,
      action: "promote",
      targetLayer: "recent",
      confidence: 0.8,
      scores: { recurrence: 2, weight: 1, utility: 1, risk: 1, freshness: 3 },
      reason: "shadow",
      applied: 0,
      rejectionReason: null,
      priorJson: { layer: "working" },
      createdAt: "2026-11-29T12:00:00.000Z",
    });

    expect(store.listReviews(3)).toHaveLength(1);
    expect(store.listDecisions()).toHaveLength(1);
    expect(database.prepare(`SELECT personality_id, applied FROM memory_decisions`).get()).toEqual({
      personality_id: 3,
      applied: 0,
    });
    expect(store.getMemory(memory.id).layer).toBe("working");
    expect(store.lastMemoryReviewAt(3)).toBe("2026-11-29T12:00:00.000Z");
  });

  it("adds personality_id to a decision table created before the column existed", () => {
    const database = freshDatabase();
    database.exec(`
      CREATE TABLE memory_decisions (
        decision_id TEXT PRIMARY KEY,
        review_id TEXT NOT NULL,
        memory_id TEXT NOT NULL,
        action TEXT NOT NULL,
        target_layer TEXT,
        confidence REAL,
        scores_json TEXT,
        reason TEXT,
        applied INTEGER NOT NULL DEFAULT 0,
        rejection_reason TEXT,
        prior_json TEXT,
        created_at TEXT NOT NULL
      )
    `);

    applyDualRegulatorSchema(database);

    const columns = database.prepare(`PRAGMA table_info(memory_decisions)`).all().map((column) => column.name);
    expect(columns).toContain("personality_id");
    const inserted = database.prepare(`
      INSERT INTO memory_decisions (
        decision_id, review_id, memory_id, personality_id, action, applied, created_at
      ) VALUES ('old-shape', 'review-old', '4', NULL, 'promote', 0, '2026-11-29T12:00:00.000Z')
    `).run();
    expect(inserted.changes).toBe(1);
    expect(database.prepare(`SELECT personality_id FROM memory_decisions WHERE decision_id = 'old-shape'`).get().personality_id).toBeNull();
  });
});
