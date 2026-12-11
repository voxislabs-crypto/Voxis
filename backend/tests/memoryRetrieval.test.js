import { afterAll, describe, expect, it, vi } from "vitest";

// This suite mutates fixture rows. Select an isolated database before any
// database-backed module is evaluated; never fall back to backend/voxis.sqlite.
const TEST_DATABASE_PATH = vi.hoisted(() => {
  const tempRoot = process.env.TEMP || process.env.TMP || ".";
  const file = `${tempRoot.replace(/[\\/]$/, "")}/voxis-memory-retrieval-${process.pid}-${Date.now()}.sqlite`;
  process.env.VOXIS_SQLITE_PATH = file;
  return file;
});
import db from "../db/db.js";
import { stageMemoryCandidate } from "../services/memoryCandidateService.js";
import {
  createVisionMemoryCandidate,
  getRelevantPersonalityMemory,
  getAllPersonalityMemory,
  pruneMemories,
  retrieveMemories,
  upsertMemoryFact,
} from "../models/memoryModel.js";
import { getAllUserMemory, getRelevantUserMemory, upsertUserMemory } from "../models/userMemoryModel.js";

const RETRIEVE_ID = 8800011;
const PRUNE_ID = 8800012;
const OTHER_PERSONALITY_ID = 8800014;
const USER_ID = 8800013;
const OTHER_USER_ID = 8800015;
const NOW = Date.parse("2026-10-27T00:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function sqlTime(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

function ensurePersonality(personalityId) {
  db.prepare(
    `INSERT OR IGNORE INTO personalities (id, name, description, traits, quirks, mood, systemPrompt)
     VALUES (?, 'Retrieval Probe', 'temporary retrieval probe', '[]', '[]', 'neutral', 'probe')`,
  ).run(personalityId);
}

function ensureUser(userId) {
  db.prepare(
    `INSERT OR IGNORE INTO users (id, displayName, ageBand, locale)
     VALUES (?, 'Retrieval Probe User', 'adult', 'en-US')`,
  ).run(userId);
}

function wipe(personalityId) {
  const mainDatabase = db.prepare("PRAGMA database_list").all()
    .find((entry) => entry.name === "main")?.file;
  const normalizedMain = String(mainDatabase || "").replace(/\\/g, "/").toLowerCase();
  const normalizedTest = String(TEST_DATABASE_PATH).replace(/\\/g, "/").toLowerCase();
  if (!normalizedMain || normalizedMain !== normalizedTest) {
    throw new Error(`Refusing fixture cleanup against non-test database: ${mainDatabase || "unknown"}`);
  }
  db.prepare(`DELETE FROM memory_keyword_index WHERE personalityId = ?`).run(personalityId);
  db.prepare(`DELETE FROM personality_memory WHERE personalityId = ?`).run(personalityId);
  db.prepare(`DELETE FROM personalities WHERE id = ? AND name = 'Retrieval Probe'`).run(personalityId);
}

function ageMemory(id, createdMs, accessedMs = null) {
  db.prepare(
    `UPDATE personality_memory
     SET createdAt = ?, lastAccessedAt = ?, accessCount = 0
     WHERE id = ?`,
  ).run(sqlTime(createdMs), accessedMs == null ? null : sqlTime(accessedMs), id);
}

describe("temporal memory retrieval", () => {
  afterAll(() => {
    db.prepare("DELETE FROM user_memory WHERE userId = ?").run(USER_ID);
    db.prepare("DELETE FROM users WHERE id = ? AND displayName = 'Retrieval Probe User'").run(USER_ID);
    wipe(RETRIEVE_ID);
    wipe(OTHER_PERSONALITY_ID);
    wipe(PRUNE_ID);
  });

  it("has creation, last access, and access count columns", () => {
    const columns = db.prepare(`PRAGMA table_info(personality_memory)`).all().map((column) => column.name);
    expect(columns).toContain("createdAt");
    expect(columns).toContain("lastAccessedAt");
    expect(columns).toContain("accessCount");
  });

  it("keeps an old anchor ahead of an equally matching normal memory", async () => {
    wipe(RETRIEVE_ID);
    ensurePersonality(RETRIEVE_ID);
    const text = "harbor ledger budget plan";
    const normalId = upsertMemoryFact(RETRIEVE_ID, text, "note", 8, { userId: USER_ID });
    const anchorId = upsertMemoryFact(RETRIEVE_ID, "harbor ledger only", "note", 9, { userId: USER_ID });
    ageMemory(normalId, NOW - (90 * DAY));
    ageMemory(anchorId, NOW - (90 * DAY));

    const [first] = await retrieveMemories(RETRIEVE_ID, text, 1, {
      nowMs: NOW,
      queryEmbedding: null,
      userId: USER_ID,
    });

    expect(first.id).toBe(anchorId);
    expect(first.accessCount).toBe(1);
    expect(first.lastAccessedAt).toBeTruthy();
  });

  it("isolates conversational retrieval by both persona and user", async () => {
    wipe(RETRIEVE_ID);
    wipe(OTHER_PERSONALITY_ID);
    ensurePersonality(RETRIEVE_ID);
    ensurePersonality(OTHER_PERSONALITY_ID);
    const ownId = upsertMemoryFact(
      RETRIEVE_ID,
      "private violet telescope preference",
      "note",
      5,
      { userId: USER_ID },
    );
    const otherUserId = upsertMemoryFact(
      RETRIEVE_ID,
      "private violet telescope secret",
      "note",
      5,
      { userId: OTHER_USER_ID },
    );
    const otherPersonaId = upsertMemoryFact(
      OTHER_PERSONALITY_ID,
      "private violet telescope discovery",
      "note",
      5,
      { userId: USER_ID },
    );

    const memories = await getRelevantPersonalityMemory(
      RETRIEVE_ID,
      "violet telescope",
      10,
      { userId: USER_ID },
    );

    expect(memories.map((memory) => memory.id)).toContain(ownId);
    expect(memories.map((memory) => memory.id)).not.toContain(otherUserId);
    expect(memories.map((memory) => memory.id)).not.toContain(otherPersonaId);
  });

  it("keeps legacy-unscoped persona and user memories out of normal retrieval", async () => {
    wipe(RETRIEVE_ID);
    ensurePersonality(RETRIEVE_ID);
    ensureUser(USER_ID);

    const personaScopedId = upsertMemoryFact(
      RETRIEVE_ID,
      "scoped persona retrieval control",
      "fact",
      8,
      { userId: USER_ID },
    );
    const personaLegacyId = Number(db.prepare(`
      INSERT INTO personality_memory (personalityId, memoryType, content, importance, scopeType, enabled)
      VALUES (?, 'fact', 'legacy persona quarantine probe', 10, 'legacy_unscoped', 1)
    `).run(RETRIEVE_ID).lastInsertRowid);

    const userScopedId = upsertUserMemory(
      USER_ID,
      "scoped user retrieval control",
      "fact",
      8,
      { personalityId: RETRIEVE_ID },
    );
    const userGlobalId = upsertUserMemory(USER_ID, "scoped global user preference", "preference", 7, { scopeType: "user_global" });
    const userLegacyId = Number(db.prepare(`
      INSERT INTO user_memory (userId, memoryType, content, importance, scopeType)
      VALUES (?, 'fact', 'legacy user quarantine probe', 10, 'legacy_unscoped')
    `).run(USER_ID).lastInsertRowid);

    const personaMemories = await getRelevantPersonalityMemory(
      RETRIEVE_ID,
      "retrieval control quarantine probe",
      10,
      { userId: USER_ID },
    );
    const userGlobalOnly = getAllUserMemory(USER_ID);
    expect(userGlobalOnly.map((memory) => memory.id)).toContain(userGlobalId);
    expect(userGlobalOnly.map((memory) => memory.id)).not.toContain(userLegacyId);

    const userMemories = await getRelevantUserMemory(
      USER_ID,
      "retrieval control quarantine probe",
      10,
      { personalityId: RETRIEVE_ID },
    );

    expect(personaMemories.map((memory) => memory.id)).toContain(personaScopedId);
    expect(personaMemories.map((memory) => memory.id)).not.toContain(personaLegacyId);
    const journalMemories = getAllPersonalityMemory(RETRIEVE_ID, { userId: USER_ID });
    const unscopedJournalMemories = getAllPersonalityMemory(RETRIEVE_ID);
    expect(journalMemories.map((memory) => memory.id)).toContain(personaScopedId);
    expect(journalMemories.map((memory) => memory.id)).not.toContain(personaLegacyId);
    expect(unscopedJournalMemories).toEqual([]);
    expect(userMemories.map((memory) => memory.id)).toContain(userScopedId);
    expect(userMemories.map((memory) => memory.id)).not.toContain(userLegacyId);
  });

  it("gates high-importance schemes by current-turn relevance but preserves durable anchors", async () => {
    wipe(RETRIEVE_ID);
    ensurePersonality(RETRIEVE_ID);
    const schemeId = upsertMemoryFact(
      RETRIEVE_ID,
      "Dark Ara plans to inspect the Voxis Forge approval boundary and containment.py",
      "scheme",
      10,
      { userId: USER_ID },
    );
    const identityId = upsertMemoryFact(
      RETRIEVE_ID,
      "The user prefers to be called Kai",
      "user_fact",
      10,
      { userId: USER_ID },
    );

    const related = await getRelevantPersonalityMemory(
      RETRIEVE_ID,
      "What is in the Voxis Forge approval boundary?",
      10,
      { userId: USER_ID },
    );
    expect(related.some((memory) => memory.id === schemeId)).toBe(true);
    expect(related.some((memory) => memory.id === identityId)).toBe(true);

    const unrelated = await getRelevantPersonalityMemory(
      RETRIEVE_ID,
      "What should we cook for dinner tonight?",
      10,
      { userId: USER_ID },
    );
    expect(unrelated.some((memory) => memory.id === schemeId)).toBe(false);
    expect(unrelated.some((memory) => memory.id === identityId)).toBe(true);
  });

  it("returns candidate provenance with promoted personality memories", async () => {
    wipe(RETRIEVE_ID);
    ensurePersonality(RETRIEVE_ID);
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "off");
    const staged = stageMemoryCandidate({
      targetType: "personality",
      targetId: RETRIEVE_ID,
      content: "The user may prefer quiet violet workspaces.",
      memoryType: "preference",
      importance: 6,
      sourceModality: "text",
      sourceTurnId: "turn-provenance-1",
      scopeType: "persona_user",
      scopePersonalityId: RETRIEVE_ID,
      scopeUserId: USER_ID,
      extractorName: "test",
      provenanceClass: "inferred",
      evidenceSummary: "Test-only inferred claim.",
    });
    vi.unstubAllEnvs();

    expect(staged.lifecycleStatus).toBe("compatibility_bypassed");
    const memories = await getRelevantPersonalityMemory(
      RETRIEVE_ID,
      "quiet violet workspaces",
      5,
      { userId: USER_ID },
    );
    expect(memories).toEqual(expect.arrayContaining([
      expect.objectContaining({
        content: "The user may prefer quiet violet workspaces.",
        provenanceClass: "inferred",
      }),
    ]));
  });

  it("preserves source acquisition time separately from database creation time", () => {
    wipe(RETRIEVE_ID);
    ensurePersonality(RETRIEVE_ID);
    const sourceOccurredAt = "2026-10-25T18:42:00.000Z";
    const memoryId = upsertMemoryFact(
      RETRIEVE_ID,
      "source timestamp probe",
      "note",
      5,
      { userId: USER_ID, sourceOccurredAt },
    );
    const row = db.prepare(
      `SELECT sourceOccurredAt, createdAt FROM personality_memory WHERE id = ?`,
    ).get(memoryId);

    expect(row.sourceOccurredAt).toBe(sourceOccurredAt);
    expect(row.createdAt).not.toBe(sourceOccurredAt);
  });

  it("retrieves a matching vision candidate through normal personality memory retrieval", async () => {
    wipe(RETRIEVE_ID);
    ensurePersonality(RETRIEVE_ID);
    const visionId = createVisionMemoryCandidate({
      personalityId: RETRIEVE_ID,
      userId: USER_ID,
      observation: {
        observationId: "obs-blue-mug",
        mediaId: "media-blue-mug",
        sceneSummary: "A blue mug sits beside a keyboard.",
        entities: [{ label: "blue mug", type: "object", confidence: 0.91 }],
        actions: [{ action: "sitting beside keyboard", status: "inferred" }],
        states: [],
      },
      relevance: { score: 0.82 },
    });

    const matching = await getRelevantPersonalityMemory(
      RETRIEVE_ID,
      "blue mug keyboard",
      5,
      { userId: USER_ID },
    );
    expect(matching.some((memory) => memory.id === visionId)).toBe(true);

    const mismatched = await getRelevantPersonalityMemory(RETRIEVE_ID, "harbor budget", 5, { userId: USER_ID });
    expect(mismatched.some((memory) => memory.id === visionId)).toBe(false);

    upsertMemoryFact(RETRIEVE_ID, "harbor budget garden plan", "note", 5, { userId: USER_ID });
    const generic = await getRelevantPersonalityMemory(RETRIEVE_ID, "harbor budget", 5, { userId: USER_ID });
    expect(generic.some((memory) => memory.memoryType === "note")).toBe(true);
  });

  it("lifts a memory that was touched in the last week", async () => {
    wipe(RETRIEVE_ID);
    ensurePersonality(RETRIEVE_ID);
    const text = "alpha harbor ledger";
    const staleId = upsertMemoryFact(RETRIEVE_ID, `${text} stale`, "note", 6, { userId: USER_ID });
    const freshTouchId = upsertMemoryFact(RETRIEVE_ID, `${text} touched`, "note", 6, { userId: USER_ID });
    ageMemory(staleId, NOW - (40 * DAY));
    ageMemory(freshTouchId, NOW - (40 * DAY), NOW - (2 * DAY));

    const [first] = await retrieveMemories(RETRIEVE_ID, text, 1, {
      nowMs: NOW,
      queryEmbedding: null,
      userId: USER_ID,
    });
    expect(first.id).toBe(freshTouchId);
  });

  it("uses the semantic blend when a query embedding is present", async () => {
    wipe(RETRIEVE_ID);
    ensurePersonality(RETRIEVE_ID);
    const alignedId = upsertMemoryFact(RETRIEVE_ID, "unrelated granite pebble", "note", 5, { userId: USER_ID });
    const crossedId = upsertMemoryFact(RETRIEVE_ID, "unrelated granite pebble twin", "note", 5, { userId: USER_ID });
    db.prepare(`UPDATE personality_memory SET embedding = ?, embeddingModel = 'test' WHERE id = ?`)
      .run(JSON.stringify([1, 0]), alignedId);
    db.prepare(`UPDATE personality_memory SET embedding = ?, embeddingModel = 'test' WHERE id = ?`)
      .run(JSON.stringify([0, 1]), crossedId);

    const [first] = await retrieveMemories(RETRIEVE_ID, "marble statue", 1, {
      nowMs: NOW,
      queryEmbedding: [1, 0],
      userId: USER_ID,
    });
    expect(first.id).toBe(alignedId);
  });

  it("fills the next slot with a different memory instead of a near duplicate", async () => {
    wipe(RETRIEVE_ID);
    ensurePersonality(RETRIEVE_ID);
    upsertMemoryFact(RETRIEVE_ID, "harbor ledger", "note", 5, { userId: USER_ID });
    upsertMemoryFact(RETRIEVE_ID, "harbor ledger copy", "note", 5, { userId: USER_ID });
    const otherId = upsertMemoryFact(RETRIEVE_ID, "quartz beacon", "note", 5, { userId: USER_ID });

    const picked = await retrieveMemories(RETRIEVE_ID, "harbor ledger quartz", 2, {
      nowMs: NOW,
      queryEmbedding: null,
      userId: USER_ID,
    });
    expect(picked).toHaveLength(2);
    expect(picked.some((memory) => memory.id === otherId)).toBe(true);
    const harborHits = picked.filter((memory) => String(memory.content).includes("harbor ledger"));
    expect(harborHits).toHaveLength(1);
  });

  it("prunes past fifty by importance times decay and drops the index rows", () => {
    wipe(PRUNE_ID);
    ensurePersonality(PRUNE_ID);
    const ancientIds = [];
    for (let index = 0; index < 5; index += 1) {
      ancientIds.push(upsertMemoryFact(PRUNE_ID, `ancient normal ledger ${index}`, "note", 5, { userId: USER_ID }));
    }
    const anchorId = upsertMemoryFact(PRUNE_ID, "ancient anchor ledger", "note", 10, { userId: USER_ID });
    for (let index = 0; index < 50; index += 1) {
      upsertMemoryFact(PRUNE_ID, `recent ledger ${index}`, "note", 5, { userId: USER_ID });
    }
    const quarantinedId = upsertMemoryFact(PRUNE_ID, "preserved legacy quarantine record", "note", 1);
    for (const id of ancientIds) ageMemory(id, NOW - (200 * DAY));
    ageMemory(anchorId, NOW - (200 * DAY));

    const removed = pruneMemories(PRUNE_ID, 50, { nowMs: NOW });
    const remaining = db
      .prepare(`SELECT id, content, scopeType FROM personality_memory WHERE personalityId = ?`)
      .all(PRUNE_ID);

    expect(removed).toBe(6);
    expect(remaining).toHaveLength(51);
    expect(remaining.find((row) => row.id === quarantinedId)?.scopeType).toBe("legacy_unscoped");
    expect(remaining.filter((row) => row.scopeType === "persona_user")).toHaveLength(50);
    expect(remaining.some((row) => row.id === anchorId)).toBe(true);
    expect(remaining.some((row) => String(row.content).startsWith("ancient normal"))).toBe(false);
    for (const id of ancientIds) {
      expect(
        db.prepare(`SELECT COUNT(*) AS count FROM memory_keyword_index WHERE memoryId = ?`).get(id).count,
      ).toBe(0);
    }
  });
});
