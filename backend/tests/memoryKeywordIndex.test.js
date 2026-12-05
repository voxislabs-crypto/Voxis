import { afterAll, describe, expect, it } from "vitest";
import db from "../db/db.js";
import {
  clearPersonalityMemory,
  createVisionMemoryCandidate,
  deleteMemoryFact,
  loadContextCandidateMemories,
  pruneMemory,
  updateMemoryFact,
  upsertMemoryFact,
} from "../models/memoryModel.js";

const BULK_ID = 8800001;
const WRITE_ID = 8800002;
const PRUNE_ID = 8800003;
const VISION_ID = 8800004;
const USER_ID = 8800005;

function ensurePersonality(personalityId) {
  db.prepare(
    `INSERT OR IGNORE INTO personalities (id, name, description, traits, quirks, mood, systemPrompt)
     VALUES (?, 'Index Probe', 'temporary index probe', '[]', '[]', 'neutral', 'probe')`,
  ).run(personalityId);
}

function wipe(personalityId) {
  db.prepare(`DELETE FROM memory_keyword_index WHERE personalityId = ?`).run(personalityId);
  db.prepare(`DELETE FROM personality_memory WHERE personalityId = ?`).run(personalityId);
  db.prepare(`DELETE FROM personalities WHERE id = ? AND name = 'Index Probe'`).run(personalityId);
}

function indexCount(personalityId) {
  return db
    .prepare(`SELECT COUNT(*) AS count FROM memory_keyword_index WHERE personalityId = ?`)
    .get(personalityId).count;
}

describe("memory keyword index", () => {
  afterAll(() => {
    wipe(BULK_ID);
    wipe(WRITE_ID);
    wipe(PRUNE_ID);
    wipe(VISION_ID);
  });

  it("backfills old rows on the first context call and answers the second from the index", () => {
    wipe(BULK_ID);
    ensurePersonality(BULK_ID);
    const insert = db.prepare(
      `INSERT INTO personality_memory (
         personalityId, memoryType, content, importance, enabled, scopeType, scopeUserId
       ) VALUES (?, 'note', ?, ?, 1, 'persona_user', ?)`,
    );
    const seed = db.transaction(() => {
      for (let index = 0; index < 3000; index += 1) {
        insert.run(BULK_ID, `noise ledger alpha bravo charlie item ${index}`, 3, USER_ID);
      }
      for (let index = 0; index < 25; index += 1) {
        insert.run(BULK_ID, `zephyrquartz signal ledger ${index}`, 6, USER_ID);
      }
      insert.run(BULK_ID, "quiet anchor beacon for the persona", 9, USER_ID);
    });
    seed();

    expect(indexCount(BULK_ID)).toBe(0);

    const firstStarted = performance.now();
    const first = loadContextCandidateMemories(BULK_ID, "zephyrquartz signal", { userId: USER_ID });
    const firstMs = performance.now() - firstStarted;

    expect(first.retrieval).toBe("scan");
    expect(indexCount(BULK_ID)).toBeGreaterThan(0);

    const secondStarted = performance.now();
    const second = loadContextCandidateMemories(BULK_ID, "zephyrquartz signal", { userId: USER_ID });
    const secondMs = performance.now() - secondStarted;

    expect(second.retrieval).toBe("index");
    expect(secondMs).toBeLessThan(50);
    expect(secondMs).toBeLessThan(firstMs);
    expect(second.memories.some((memory) => String(memory.content).includes("zephyrquartz"))).toBe(true);
    expect(second.memories.some((memory) => Number(memory.importance) >= 8)).toBe(true);

    const missed = loadContextCandidateMemories(BULK_ID, "xylophonequartz", { userId: USER_ID });
    expect(missed.retrieval).toBe("scan");
    expect(missed.memories.length).toBeLessThanOrEqual(40);
  }, 30000);

  it("indexes writes and drops keywords when a memory is deleted or edited", () => {
    wipe(WRITE_ID);
    ensurePersonality(WRITE_ID);
    const memoryId = Number(upsertMemoryFact(
      WRITE_ID,
      "zephyrquartz arrived by upsert",
      "note",
      5,
      { userId: USER_ID },
    ));
    const loaded = loadContextCandidateMemories(WRITE_ID, "zephyrquartz arrived", { userId: USER_ID });

    expect(loaded.retrieval).toBe("index");
    expect(loaded.memories.some((memory) => Number(memory.id) === memoryId)).toBe(true);

    updateMemoryFact(memoryId, {
      content: "bramblewick replaced the old phrase",
      memoryType: "note",
      importance: 5,
      enabled: 1,
    });

    const edited = loadContextCandidateMemories(WRITE_ID, "bramblewick replaced", { userId: USER_ID });
    expect(edited.retrieval).toBe("index");
    expect(edited.memories.some((memory) => String(memory.content).includes("bramblewick"))).toBe(true);

    const stale = loadContextCandidateMemories(WRITE_ID, "zephyrquartz arrived", { userId: USER_ID });
    expect(stale.retrieval).toBe("scan");

    deleteMemoryFact(memoryId);
    expect(
      db.prepare(`SELECT COUNT(*) AS count FROM memory_keyword_index WHERE memoryId = ?`).get(memoryId).count,
    ).toBe(0);
  });

  it("removes index rows for pruned and cleared memories", () => {
    wipe(PRUNE_ID);
    ensurePersonality(PRUNE_ID);
    for (let index = 0; index < 55; index += 1) {
      const token = index < 5 ? "prunegone" : "prunekeep";
      upsertMemoryFact(PRUNE_ID, `${token} ledger row ${index} alpha`, "note", 4, { userId: USER_ID });
    }

    pruneMemory(PRUNE_ID, 50);
    const kept = loadContextCandidateMemories(PRUNE_ID, "prunekeep ledger", { userId: USER_ID });
    expect(kept.retrieval).toBe("index");
    expect(kept.memories.some((memory) => String(memory.content).includes("prunegone"))).toBe(false);

    const gone = loadContextCandidateMemories(PRUNE_ID, "prunegone", { userId: USER_ID });
    expect(gone.retrieval).toBe("scan");
    expect(gone.memories.some((memory) => String(memory.content).includes("prunegone"))).toBe(false);

    clearPersonalityMemory(PRUNE_ID);
    expect(indexCount(PRUNE_ID)).toBe(0);
  });

  it("stores vision provenance in the working tier and indexes it for normal retrieval", () => {
    wipe(VISION_ID);
    ensurePersonality(VISION_ID);
    const observation = {
      observationId: "obs-vision-keyword-index",
      mediaId: "media-vision-keyword-index",
      sceneSummary: "A blue mug sits beside a keyboard.",
      entities: [{
        type: "object",
        label: "blue mug",
        confidence: 0.91,
        attributes: [{ key: "color", value: "blue", status: "observed" }],
      }],
      actions: [{
        action: "sitting beside the keyboard",
        status: "inferred",
      }],
      states: [],
    };

    const memoryId = createVisionMemoryCandidate({
      personalityId: VISION_ID,
      userId: USER_ID,
      observation,
      relevance: { score: 0.82, reason: "Matched current topic terms: mug" },
    });
    const memory = db.prepare(
      `SELECT memoryType, content, importance, layer, expiresAt, sourceType,
              sourceRef, metadataJson, embedding
       FROM personality_memory WHERE id = ?`,
    ).get(memoryId);
    const metadata = JSON.parse(memory.metadataJson);

    expect(memory).toMatchObject({
      memoryType: "vision_observation",
      importance: 5,
      layer: "working",
      expiresAt: null,
      sourceType: "vision",
      sourceRef: observation.observationId,
      embedding: "",
    });
    expect(memory.content).toContain("A blue mug sits beside a keyboard.");
    expect(memory.content).toContain("color: blue (observed)");
    expect(memory.content).toContain("sitting beside the keyboard (inferred)");
    expect(metadata).toMatchObject({
      origin: "vision_observation",
      observationId: observation.observationId,
      mediaId: observation.mediaId,
      confidence: 0.91,
      relevanceScore: 0.82,
      embedding: null,
      links: [{
        type: "observation",
        observationId: observation.observationId,
        mediaId: observation.mediaId,
      }],
    });

    const retrieved = loadContextCandidateMemories(VISION_ID, "blue mug keyboard", { userId: USER_ID });
    expect(retrieved.memories.some((row) => row.id === memoryId)).toBe(true);

    const ordinaryId = upsertMemoryFact(
      VISION_ID,
      "ordinary garden memory",
      "note",
      5,
      { userId: USER_ID },
    );
    const ordinary = db.prepare(
      `SELECT sourceType, sourceRef FROM personality_memory WHERE id = ?`,
    ).get(ordinaryId);
    expect(ordinary).toEqual({ sourceType: "", sourceRef: "" });
  });
});
