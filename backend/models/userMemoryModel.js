import db from "../db/db.js";
import {
  generateEmbedding,
  getEmbeddingModelName,
  isEmbeddingConfigured,
} from "../services/llmService.js";

function parseEmbedding(value) {
  if (!value) {
    return [];
  }

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.map((item) => Number(item)).filter((item) => Number.isFinite(item))
      : [];
  } catch {
    return [];
  }
}

function normalizeMemoryRow(row) {
  if (!row) {
    return null;
  }

  const embedding = parseEmbedding(row.embedding);
  return {
    ...row,
    embedding,
    hasEmbedding: embedding.length > 0,
  };
}

function stripEmbedding(row) {
  if (!row) {
    return null;
  }

  const { embedding, hasEmbedding, embeddingModel, ...memory } = row;
  return memory;
}

function tokenize(text) {
  return new Set(
    String(text || "")
      .toLowerCase()
      .match(/[a-z0-9]{3,}/g) || [],
  );
}

function lexicalSimilarity(query, content) {
  const queryTokens = tokenize(query);
  const contentTokens = tokenize(content);
  if (queryTokens.size === 0 || contentTokens.size === 0) {
    return 0;
  }

  let overlap = 0;
  for (const token of queryTokens) {
    if (contentTokens.has(token)) {
      overlap += 1;
    }
  }

  return overlap / Math.max(queryTokens.size, contentTokens.size);
}

function cosineSimilarity(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length === 0 || left.length !== right.length) {
    return null;
  }

  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;

  for (let index = 0; index < left.length; index += 1) {
    const leftValue = left[index];
    const rightValue = right[index];
    dot += leftValue * rightValue;
    leftMagnitude += leftValue * leftValue;
    rightMagnitude += rightValue * rightValue;
  }

  if (leftMagnitude === 0 || rightMagnitude === 0) {
    return null;
  }

  return dot / (Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude));
}

function listUserMemoryRows(userId, personalityId = null) {
  const scopedPersonalityId = Number(personalityId);
  if (!Number.isInteger(scopedPersonalityId) || scopedPersonalityId <= 0) {
    return db.prepare(
      `SELECT id, userId, memoryType, content, importance, embedding, embeddingModel,
              createdAt, updatedAt, scopeType, scopePersonalityId,
              (SELECT candidate.provenanceClass FROM memory_candidates AS candidate
               WHERE candidate.targetType = 'user'
                 AND candidate.targetId = user_memory.userId
                 AND candidate.promotedMemoryId = user_memory.id
               ORDER BY candidate.createdAt DESC LIMIT 1) AS provenanceClass,
              sourceOccurredAt
       FROM user_memory
       WHERE userId = ?
       ORDER BY importance DESC, id DESC`,
    ).all(userId).map(normalizeMemoryRow).filter((memory) => memory.scopeType === "user_global");
  }
  return db.prepare(
    `SELECT id, userId, memoryType, content, importance, embedding, embeddingModel,
            createdAt, updatedAt, scopeType, scopePersonalityId,
              (SELECT candidate.provenanceClass FROM memory_candidates AS candidate
               WHERE candidate.targetType = 'user'
                 AND candidate.targetId = user_memory.userId
                 AND candidate.promotedMemoryId = user_memory.id
               ORDER BY candidate.createdAt DESC LIMIT 1) AS provenanceClass,
              sourceOccurredAt
     FROM user_memory
     WHERE userId = ?
       AND (scopeType = 'user_global'
         OR (scopeType = 'persona_user' AND scopePersonalityId = ?))
     ORDER BY importance DESC, id DESC`,
  ).all(userId, scopedPersonalityId).map(normalizeMemoryRow);
}

function getScoredMemory(memory, query, queryEmbedding) {
  const semanticScore = queryEmbedding ? cosineSimilarity(queryEmbedding, memory.embedding) : null;
  const lexicalScore = lexicalSimilarity(query, memory.content);
  const importanceScore = Math.min(1, Math.max(0, Number(memory.importance || 0) / 10));

  if (semanticScore !== null) {
    return semanticScore * 0.75 + lexicalScore * 0.15 + importanceScore * 0.1;
  }

  return lexicalScore * 0.65 + importanceScore * 0.35;
}

function persistEmbeddingForMemory(id, embedding, embeddingModel = getEmbeddingModelName()) {
  if (!Array.isArray(embedding) || embedding.length === 0) {
    return;
  }

  db.prepare(
    `UPDATE user_memory
     SET embedding = ?, embeddingModel = ?, updatedAt = CURRENT_TIMESTAMP
     WHERE id = ?`,
  ).run(JSON.stringify(embedding), embeddingModel || "", id);
}

export function getAllUserMemory(userId, personalityId = null) {
  return listUserMemoryRows(userId, personalityId).map(stripEmbedding);
}

export async function getRelevantUserMemory(userId, query, limit = 4, options = {}) {
  const personalityId = Number(options.personalityId);
  if (!Number.isInteger(personalityId) || personalityId <= 0) return [];
  const normalizedQuery = String(query || "").trim();
  if (!normalizedQuery) {
    return getAllUserMemory(userId, personalityId).slice(0, limit);
  }

  const memories = listUserMemoryRows(userId, personalityId);
  if (!memories.length) {
    return [];
  }

  const identityAnchor = memories.find(
    (memory) => String(memory.memoryType || "").trim().toLowerCase() === "identity",
  );
  const anchors = [
    ...(identityAnchor ? [identityAnchor] : []),
    ...memories
      .filter((memory) => (
        memory.importance >= 9
        && memory !== identityAnchor
      ))
      .slice(0, identityAnchor ? 1 : 2),
  ].map(stripEmbedding);

  let queryEmbedding = null;
  if (isEmbeddingConfigured()) {
    try {
      queryEmbedding = await generateEmbedding(normalizedQuery);
    } catch {
      queryEmbedding = null;
    }
  }

  const ranked = memories
    .filter((memory) => memory.importance < 9)
    .map((memory) => ({
      memory,
      score: getScoredMemory(memory, normalizedQuery, queryEmbedding),
    }))
    .sort((left, right) => right.score - left.score || right.memory.importance - left.memory.importance)
    .slice(0, limit)
    .map(({ memory }) => stripEmbedding(memory));

  return [...anchors, ...ranked];
}

export function upsertUserMemory(
  userId,
  content,
  memoryType = "preference",
  importance = 5,
  { personalityId = null, scopeType: requestedScopeType = null, sourceOccurredAt = null } = {},
) {
  const normalizedContent = String(content || "").trim();
  if (!normalizedContent) {
    return null;
  }
  const scopePersonalityId = Number(personalityId);
  const scoped = Number.isInteger(scopePersonalityId) && scopePersonalityId > 0;
  const scopeType = requestedScopeType === "user_global"
    ? "user_global"
    : (scoped ? "persona_user" : "legacy_unscoped");
  if (scopeType === "user_global" && scoped) {
    throw new TypeError("User-global memory cannot have a personality scope.");
  }

  const existing = db
    .prepare(
      `SELECT id, importance
       FROM user_memory
       WHERE userId = ? AND content = ? AND scopeType = ? AND scopePersonalityId IS ?`,
    )
    .get(userId, normalizedContent, scopeType, scoped ? scopePersonalityId : null);

  if (existing) {
    if (importance > existing.importance) {
      db.prepare(
        `UPDATE user_memory
         SET importance = ?, updatedAt = CURRENT_TIMESTAMP
         WHERE id = ?`,
      ).run(importance, existing.id);
    }

    return existing.id;
  }

  const result = db.prepare(
    `INSERT INTO user_memory (
       userId, memoryType, content, importance, scopeType, scopePersonalityId, sourceOccurredAt
     ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    userId,
    memoryType,
    normalizedContent,
    importance,
    scopeType,
    scopeType === "persona_user" ? scopePersonalityId : null,
    sourceOccurredAt,
  );

  return Number(result.lastInsertRowid);
}

export async function upsertUserMemoryWithEmbedding(
  userId,
  content,
  memoryType = "preference",
  importance = 5,
  options = {},
) {
  const memoryId = upsertUserMemory(userId, content, memoryType, importance, options);
  if (!memoryId || !isEmbeddingConfigured()) {
    return memoryId;
  }

  try {
    const embedding = await generateEmbedding(content);
    persistEmbeddingForMemory(memoryId, embedding);
  } catch {
    // Additive enhancement only.
  }

  return memoryId;
}

export function updateUserMemory(memoryId, { content, memoryType, importance }) {
  db.prepare(
    `UPDATE user_memory
     SET content = ?, memoryType = ?, importance = ?, embedding = '', embeddingModel = '', updatedAt = CURRENT_TIMESTAMP
     WHERE id = ?`,
  ).run(content, memoryType, importance, memoryId);

  return stripEmbedding(normalizeMemoryRow(db.prepare(`SELECT * FROM user_memory WHERE id = ?`).get(memoryId)));
}

export function deleteUserMemory(memoryId, userId) {
  db.prepare(`DELETE FROM user_memory WHERE id = ? AND userId = ?`).run(memoryId, userId);
}
