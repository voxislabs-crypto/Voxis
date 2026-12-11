import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { applyDualRegulatorSchema } from "../services/dualRegulatorSchema.js";
import { createSqliteStore } from "../services/dualRegulatorStore.js";
import { summarizeRegulation } from "../services/dualRegulatorMetrics.js";
import {
  clearPersonalityMemory,
  deleteMemoryFact,
  pruneMemories,
  pruneMemory,
} from "../models/memoryModel.js";
import { buildShadowReport } from "../scripts/dualRegulatorShadowReport.js";

function memoryDatabase() {
  const database = new Database(":memory:");
  database.exec(`
    CREATE TABLE personality_memory (
      id INTEGER PRIMARY KEY,
      personalityId INTEGER NOT NULL,
      memoryType TEXT NOT NULL DEFAULT 'note',
      content TEXT NOT NULL,
      importance INTEGER NOT NULL DEFAULT 5,
      layer TEXT NOT NULL DEFAULT 'working',
      scopeType TEXT NOT NULL DEFAULT 'persona_user',
      createdAt TEXT,
      lastAccessedAt TEXT
    );
    CREATE TABLE memory_keyword_index (
      keyword TEXT NOT NULL,
      memoryId INTEGER NOT NULL,
      personalityId INTEGER NOT NULL,
      PRIMARY KEY (keyword, memoryId)
    );
  `);
  return database;
}

function insertMemory(database, { id, personalityId, content, importance = 4, layer = "working" }) {
  database.prepare(`
    INSERT INTO personality_memory (id, personalityId, content, importance, layer, createdAt)
    VALUES (?, ?, ?, ?, ?, '2026-01-01 00:00:00')
  `).run(id, personalityId, content, importance, layer);
  database.prepare(`
    INSERT INTO memory_keyword_index (keyword, memoryId, personalityId) VALUES ('ledger', ?, ?)
  `).run(id, personalityId);
}

describe("regulation safeguards", () => {
  it("reads SQLite decision column names in the summary", () => {
    const summary = summarizeRegulation({
      listMemories: () => [{ id: 5, personalityId: 25, layer: "recent" }],
      listDecisions: () => ([
        { memory_id: "5", action: "promote", applied: 1, rejection_reason: null, personality_id: 25 },
        { memory_id: "9", action: "hold", applied: 0, rejection_reason: "hold_limit", personality_id: 25 },
        { memory_id: "8", action: "promote", applied: 1, rejection_reason: null, personality_id: 23 },
        { memory_id: "5", action: "allow_decay", applied: 1, rejection_reason: null, personality_id: null },
      ]),
      listReviews: () => [{ status: "failed", shadow: 1 }],
      listInfluences: () => [],
    }, 25);

    expect(summary.promotions).toBe(1);
    expect(summary.holdExhausted).toBe(1);
    expect(summary.rejections).toBe(1);
    expect(summary.allowDecay).toBe(1);
    expect(summary.reviewFailures).toBe(1);
    expect(summary.shadowReviews).toBe(1);
  });

  it("stores personality_id on sqlite decisions and keeps it out of the other personality summary", () => {
    const database = new Database(":memory:");
    database.exec(`
      CREATE TABLE personality_memory (
        id INTEGER PRIMARY KEY,
        personalityId INTEGER NOT NULL,
        memoryType TEXT NOT NULL DEFAULT 'note',
        content TEXT NOT NULL,
        importance INTEGER NOT NULL DEFAULT 5,
        enabled INTEGER NOT NULL DEFAULT 1,
        createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        lastAccessedAt TEXT,
        accessCount INTEGER NOT NULL DEFAULT 0,
        embedding TEXT NOT NULL DEFAULT '',
        embeddingModel TEXT NOT NULL DEFAULT ''
      )
    `);
    database.prepare(`
      INSERT INTO personality_memory (personalityId, memoryType, content, importance)
      VALUES (25, 'note', 'secret pilot fact', 5)
    `).run();
    applyDualRegulatorSchema(database);
    const store = createSqliteStore(database);
    const memory = store.listMemories(25)[0];
    store.insertDecision({
      decisionId: "decision-pilot",
      reviewId: "review-pilot",
      memoryId: String(memory.id),
      personalityId: 25,
      action: "promote",
      targetLayer: "recent",
      confidence: 0.8,
      scores: null,
      reason: "shadow",
      applied: 0,
      rejectionReason: null,
      priorJson: { personalityId: 25, layer: "working" },
      createdAt: "2026-12-06T12:00:00.000Z",
    });

    expect(database.prepare(`SELECT personality_id FROM memory_decisions`).get().personality_id).toBe(25);
    expect(summarizeRegulation(store, 25).promotions).toBe(0);
    expect(summarizeRegulation(store, 23).promotions).toBe(0);
    const report = buildShadowReport(database);
    expect(report).toContain("decisionPersonality 25");
    expect(report).toContain("applied 0");
    expect(report).not.toContain("secret pilot fact");
  });

  it("keeps promoted rows through capacity prune and still allows an explicit delete", () => {
    const database = memoryDatabase();
    insertMemory(database, { id: 1, personalityId: 25, content: "working keep", importance: 8, layer: "working" });
    insertMemory(database, { id: 2, personalityId: 25, content: "working drop", importance: 4, layer: "working" });
    insertMemory(database, { id: 3, personalityId: 25, content: "working drop two", importance: 3, layer: "working" });
    insertMemory(database, { id: 4, personalityId: 25, content: "promoted recent", importance: 1, layer: "recent" });
    insertMemory(database, { id: 5, personalityId: 25, content: "promoted durable", importance: 1, layer: "long_term" });

    pruneMemory(25, 1, database);

    const remaining = database.prepare(
      `SELECT id, layer FROM personality_memory WHERE personalityId = 25 ORDER BY id`,
    ).all();
    expect(remaining.map((item) => item.id)).toEqual([1, 4, 5]);

    deleteMemoryFact(4, database);
    expect(database.prepare(`SELECT id FROM personality_memory WHERE id = 4`).get()).toBeUndefined();
    expect(database.prepare(`SELECT id FROM personality_memory WHERE id = 5`).get().id).toBe(5);

    clearPersonalityMemory(25, database);
    expect(database.prepare(`SELECT COUNT(*) AS count FROM personality_memory WHERE personalityId = 25`).get().count).toBe(0);
  });

  it("preserves legacy-unscoped rows during both capacity-pruning paths", () => {
    const database = memoryDatabase();
    insertMemory(database, { id: 1, personalityId: 25, content: "scoped keep", importance: 6 });
    insertMemory(database, { id: 2, personalityId: 25, content: "scoped drop", importance: 2 });
    database.prepare(`INSERT INTO personality_memory (id, personalityId, content, importance, scopeType, layer, createdAt) VALUES (3, 25, 'legacy archive', 1, 'legacy_unscoped', 'working', '2026-01-01 00:00:00')`).run();

    pruneMemories(25, 1, { database, nowMs: Date.parse("2026-12-06T00:00:00Z") });
    pruneMemory(25, 1, database);

    const remaining = database.prepare(`SELECT id, scopeType FROM personality_memory ORDER BY id`).all();
    expect(remaining).toContainEqual({ id: 3, scopeType: "legacy_unscoped" });
    expect(remaining.filter((row) => row.scopeType === "persona_user")).toHaveLength(1);
  });

  it("keeps a promoted row out of the temporal prune set", () => {
    const database = memoryDatabase();
    insertMemory(database, { id: 1, personalityId: 25, content: "old working", importance: 2, layer: "working" });
    insertMemory(database, { id: 2, personalityId: 25, content: "newer working", importance: 6, layer: "working" });
    insertMemory(database, { id: 3, personalityId: 25, content: "promoted recent", importance: 1, layer: "recent" });

    const removed = pruneMemories(25, 1, { database, nowMs: Date.parse("2026-12-06T00:00:00Z") });
    const remaining = database.prepare(`SELECT id FROM personality_memory ORDER BY id`).all().map((item) => item.id);

    expect(removed).toBe(1);
    expect(remaining).toEqual([2, 3]);
  });
});
