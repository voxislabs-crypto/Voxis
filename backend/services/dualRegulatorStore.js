import { applyDualRegulatorSchema } from "./dualRegulatorSchema.js";
import { emptyEvidence, emptyReview } from "./memoryEvidence.js";

function parseJson(value, fallback) {
  if (value && typeof value === "object") return value;
  if (typeof value !== "string" || !value.trim()) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function normalizeMemory(row) {
  const evidence = parseJson(row.evidence ?? row.evidenceJson, emptyEvidence());
  const review = parseJson(row.review ?? row.reviewJson, emptyReview());
  return {
    id: row.id,
    personalityId: row.personalityId ?? null,
    content: row.content ?? "",
    memoryType: row.memoryType || "note",
    importance: Number(row.importance ?? 5),
    enabled: row.enabled == null ? 1 : Number(row.enabled),
    layer: row.layer || "working",
    expiresAt: row.expiresAt || null,
    sourceType: row.sourceType || "",
    sourceRef: row.sourceRef || "",
    supersededBy: row.supersededBy || null,
    evidence: {
      ...emptyEvidence(),
      ...evidence,
      provenanceCounts: { ...(evidence.provenanceCounts || {}) },
    },
    review: { ...emptyReview(), ...review },
    tags: parseJson(row.tags ?? row.tagsJson, []),
    metadata: parseJson(row.metadata ?? row.metadataJson, {}),
    createdAt: row.createdAt || null,
    updatedAt: row.updatedAt || null,
    lastAccessedAt: row.lastAccessedAt || null,
    accessCount: Number(row.accessCount || 0),
  };
}

export function createMemoryStore(initial = []) {
  const memories = new Map();
  const decisions = [];
  const reviews = [];
  const influences = [];
  const cognitiveReviews = [];

  for (const row of initial) {
    const memory = normalizeMemory(row);
    memories.set(String(memory.id), memory);
  }

  return {
    getMemory(id) {
      const memory = memories.get(String(id));
      return memory ? structuredClone(memory) : null;
    },
    saveMemory(id, patch) {
      const current = memories.get(String(id));
      if (!current) return null;
      const next = normalizeMemory({ ...current, ...patch, id: current.id });
      memories.set(String(current.id), next);
      return structuredClone(next);
    },
    deleteMemory(id) {
      return memories.delete(String(id));
    },
    listMemories(personalityId) {
      return [...memories.values()]
        .filter((memory) => personalityId == null || memory.personalityId === personalityId)
        .map((memory) => structuredClone(memory));
    },
    insertDecision(row) {
      decisions.push({ ...row });
      return row;
    },
    listDecisions() {
      return decisions.map((row) => ({ ...row }));
    },
    insertReview(row) {
      reviews.push({ ...row });
      return row;
    },
    listReviews(personalityId) {
      return reviews
        .filter((row) => personalityId == null || row.personalityId === personalityId)
        .map((row) => ({ ...row }));
    },
    lastMemoryReviewAt(personalityId) {
      const rows = reviews.filter((row) => row.personalityId === personalityId && row.status !== "skipped");
      return rows.length ? rows[rows.length - 1].createdAt : null;
    },
    insertInfluence(row) {
      influences.push({ ...row });
      return row;
    },
    listInfluences(personalityId) {
      return influences
        .filter((row) => personalityId == null || row.personalityId === personalityId)
        .map((row) => ({ ...row }));
    },
    insertCognitiveReview(row) {
      cognitiveReviews.push({ ...row });
      return row;
    },
    listCognitiveReviews(personalityId) {
      return cognitiveReviews
        .filter((row) => personalityId == null || row.personalityId === personalityId)
        .map((row) => ({ ...row }));
    },
    lastCognitiveReviewAt(personalityId) {
      const rows = cognitiveReviews.filter((row) => row.personalityId === personalityId && row.status !== "skipped");
      return rows.length ? rows[rows.length - 1].createdAt : null;
    },
  };
}

function readMemoryRow(row) {
  return normalizeMemory(row);
}

export function createSqliteStore(database) {
  applyDualRegulatorSchema(database);

  const selectMemory = database.prepare(`SELECT * FROM personality_memory WHERE id = ?`);
  const selectForPersonality = database.prepare(`SELECT * FROM personality_memory WHERE personalityId = ?`);
  const selectAll = database.prepare(`SELECT * FROM personality_memory`);

  function writeMemory(memory) {
    database.prepare(
      `UPDATE personality_memory
       SET layer = ?, expiresAt = ?, sourceType = ?, sourceRef = ?,
           evidenceJson = ?, reviewJson = ?, supersededBy = ?, tagsJson = ?,
           metadataJson = ?, updatedAt = ?, content = ?, importance = ?, enabled = ?
       WHERE id = ?`,
    ).run(
      memory.layer,
      memory.expiresAt,
      memory.sourceType,
      memory.sourceRef,
      JSON.stringify(memory.evidence),
      JSON.stringify(memory.review),
      memory.supersededBy,
      JSON.stringify(memory.tags || []),
      JSON.stringify(memory.metadata || {}),
      memory.updatedAt || new Date().toISOString(),
      memory.content,
      memory.importance,
      memory.enabled,
      memory.id,
    );
  }

  return {
    getMemory(id) {
      const row = selectMemory.get(Number(id));
      return row ? readMemoryRow(row) : null;
    },
    saveMemory(id, patch) {
      const current = selectMemory.get(Number(id));
      if (!current) return null;
      const next = normalizeMemory({ ...readMemoryRow(current), ...patch, id: current.id });
      writeMemory(next);
      return next;
    },
    deleteMemory(id) {
      database.prepare(`DELETE FROM memory_keyword_index WHERE memoryId = ?`).run(Number(id));
      const result = database.prepare(`DELETE FROM personality_memory WHERE id = ?`).run(Number(id));
      return result.changes > 0;
    },
    listMemories(personalityId) {
      const rows = personalityId == null
        ? selectAll.all()
        : selectForPersonality.all(personalityId);
      return rows.map(readMemoryRow);
    },
    insertDecision(row) {
      database.prepare(
        `INSERT INTO memory_decisions (
           decision_id, review_id, memory_id, personality_id, action, target_layer, confidence,
           scores_json, reason, applied, rejection_reason, prior_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        row.decisionId,
        row.reviewId,
        String(row.memoryId),
        row.personalityId ?? row.personality_id ?? null,
        row.action,
        row.targetLayer,
        row.confidence,
        JSON.stringify(row.scores || null),
        row.reason || "",
        row.applied ? 1 : 0,
        row.rejectionReason,
        JSON.stringify(row.priorJson || null),
        row.createdAt,
      );
      return row;
    },
    listDecisions() {
      return database.prepare(`SELECT * FROM memory_decisions ORDER BY created_at ASC`).all();
    },
    insertReview(row) {
      database.prepare(
        `INSERT INTO memory_council_reviews (
           review_id, personality_id, created_at, rubric_version, candidate_count,
           status, input_digest, output_json, error, shadow
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        row.reviewId,
        row.personalityId ?? null,
        row.createdAt,
        row.rubricVersion,
        row.candidateCount || 0,
        row.status,
        row.inputDigest || null,
        row.outputJson || null,
        row.error || null,
        row.shadow === 0 ? 0 : 1,
      );
      return row;
    },
    listReviews(personalityId) {
      if (personalityId == null) {
        return database.prepare(`SELECT * FROM memory_council_reviews ORDER BY created_at ASC`).all();
      }
      return database.prepare(
        `SELECT * FROM memory_council_reviews WHERE personality_id = ? ORDER BY created_at ASC`,
      ).all(personalityId);
    },
    lastMemoryReviewAt(personalityId) {
      const row = database.prepare(
        `SELECT created_at FROM memory_council_reviews
         WHERE personality_id = ? AND status != 'skipped'
         ORDER BY created_at DESC LIMIT 1`,
      ).get(personalityId);
      return row?.created_at || null;
    },
    insertInfluence(row) {
      database.prepare(
        `INSERT INTO cognitive_influence_records (
           influence_id, review_id, personality_id, created_at, expires_at,
           adjustments_json, status, applied_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        row.influenceId,
        row.reviewId,
        row.personalityId ?? null,
        row.createdAt,
        row.expiresAt,
        JSON.stringify(row.adjustments || []),
        row.status,
        row.appliedAt || null,
      );
      return row;
    },
    listInfluences(personalityId) {
      const rows = personalityId == null
        ? database.prepare(`SELECT * FROM cognitive_influence_records`).all()
        : database.prepare(`SELECT * FROM cognitive_influence_records WHERE personality_id = ?`).all(personalityId);
      return rows.map((row) => ({
        influenceId: row.influence_id,
        reviewId: row.review_id,
        personalityId: row.personality_id,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        adjustments: parseJson(row.adjustments_json, []),
        status: row.status,
        appliedAt: row.applied_at,
      }));
    },
    insertCognitiveReview(row) {
      database.prepare(
        `INSERT INTO cognitive_reviews (
           review_id, personality_id, created_at, input_digest, status, output_json, error
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        row.reviewId,
        row.personalityId ?? null,
        row.createdAt,
        row.inputDigest || null,
        row.status,
        row.outputJson || null,
        row.error || null,
      );
      return row;
    },
    listCognitiveReviews(personalityId) {
      if (personalityId == null) {
        return database.prepare(`SELECT * FROM cognitive_reviews ORDER BY created_at ASC`).all();
      }
      return database.prepare(
        `SELECT * FROM cognitive_reviews WHERE personality_id = ? ORDER BY created_at ASC`,
      ).all(personalityId);
    },
    lastCognitiveReviewAt(personalityId) {
      const row = database.prepare(
        `SELECT created_at FROM cognitive_reviews
         WHERE personality_id = ? AND status != 'skipped'
         ORDER BY created_at DESC LIMIT 1`,
      ).get(personalityId);
      return row?.created_at || null;
    },
  };
}
