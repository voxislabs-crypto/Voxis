import db from "../db/db.js";

const MAX_OBSERVATION_CHARS = 500;
const MAX_CONTEXT_CHARS = 200;
const MAX_RETRIEVAL_CANDIDATES = 100;
const VISUAL_EVENT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const STOP_WORDS = new Set([
  "about", "after", "also", "and", "are", "been", "before", "but", "for", "from",
  "have", "into", "its", "just", "like", "that", "the", "their", "then", "there",
  "this", "those", "through", "under", "was", "were", "what", "when", "where",
  "which", "with", "would",
]);

function validId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function normalizeText(value, field) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text || text.length > MAX_OBSERVATION_CHARS) {
    throw new Error(`${field} must be 1 to ${MAX_OBSERVATION_CHARS} characters.`);
  }
  return text;
}

function tokenize(value) {
  return new Set(
    (String(value || "").toLowerCase().match(/[a-z0-9]{3,}/g) || [])
      .filter((token) => !STOP_WORDS.has(token)),
  );
}

function parseEmbedding(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.map(Number).filter(Number.isFinite)
      : [];
  } catch {
    return [];
  }
}

function cosineSimilarity(left, right) {
  if (!left.length || left.length !== right.length) return null;
  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
    leftMagnitude += left[index] ** 2;
    rightMagnitude += right[index] ** 2;
  }
  if (!leftMagnitude || !rightMagnitude) return null;
  return dot / (Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude));
}

export function createApprovedVisualObservation({
  userId,
  personalityId,
  modelDraft,
  content,
  sourceModel = "",
}) {
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  if (!ownerId || !personaId) {
    throw new Error("Valid user and personality ids are required.");
  }

  const draft = normalizeText(modelDraft, "modelDraft");
  const approvedContent = normalizeText(content, "content");
  const model = String(sourceModel || "").trim().slice(0, 120);
  const result = db.prepare(
    `INSERT INTO visual_observations (
       userId, personalityId, content, modelDraft, sourceModel
     ) VALUES (?, ?, ?, ?, ?)`,
  ).run(ownerId, personaId, approvedContent, draft, model);

  return getVisualObservationById(result.lastInsertRowid, ownerId, personaId);
}

export function createAutomaticVisualObservation({
  userId,
  personalityId,
  content,
  modelDraft,
  sourceModel = "",
  context = "",
  subjectType = "unknown",
  confidence,
  now = Date.now(),
}) {
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  if (!ownerId || !personaId) {
    throw new Error("Valid user and personality ids are required.");
  }

  const observedContent = normalizeText(content, "content");
  const draft = normalizeText(modelDraft, "modelDraft");
  const noteContext = String(context || "").replace(/\s+/g, " ").trim().slice(0, MAX_CONTEXT_CHARS);
  const model = String(sourceModel || "").trim().slice(0, 120);
  const subject = ["self", "person", "object", "scene", "unknown"].includes(subjectType)
    ? subjectType
    : "unknown";
  const certainty = Number(confidence);
  if (!Number.isFinite(certainty) || certainty < 0.65 || certainty > 1) {
    throw new Error("Automatic visual memories require confidence from 0.65 to 1.");
  }

  const duplicate = db.prepare(
    `SELECT id
     FROM visual_observations
     WHERE userId = ? AND personalityId = ? AND recordKind = 'event'
       AND content = ? AND datetime(createdAt) >= datetime('now', '-15 minutes')
       AND (expiresAt IS NULL OR datetime(expiresAt) > datetime('now'))
     ORDER BY id DESC
     LIMIT 1`,
  ).get(ownerId, personaId, observedContent);
  if (duplicate) {
    return getVisualObservationById(duplicate.id, ownerId, personaId);
  }

  const observedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + VISUAL_EVENT_RETENTION_MS).toISOString();
  const result = db.prepare(
    `INSERT INTO visual_observations (
       userId, personalityId, content, modelDraft, sourceType, sourceModel,
       recordKind, observedAt, expiresAt, confidence, context, subjectType
     ) VALUES (?, ?, ?, ?, 'vision_event', ?, 'event', ?, ?, ?, ?, ?)`,
  ).run(
    ownerId,
    personaId,
    observedContent,
    draft,
    model,
    observedAt,
    expiresAt,
    certainty,
    noteContext,
    subject,
  );

  return getVisualObservationById(result.lastInsertRowid, ownerId, personaId);
}

export function setVisualObservationEmbedding(id, userId, personalityId, embedding, modelName) {
  const observationId = validId(id);
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  if (!observationId || !ownerId || !personaId) return false;
  if (
    !Array.isArray(embedding)
    || !embedding.length
    || embedding.length > 10_000
    || embedding.some((value) => !Number.isFinite(Number(value)))
  ) {
    throw new Error("A finite visual-memory embedding is required.");
  }

  const result = db.prepare(
    `UPDATE visual_observations
     SET embedding = ?, embeddingModel = ?
     WHERE id = ? AND userId = ? AND personalityId = ?`,
  ).run(
    JSON.stringify(embedding.map(Number)),
    String(modelName || "").trim().slice(0, 120),
    observationId,
    ownerId,
    personaId,
  );
  return Number(result.changes) > 0;
}

export function getVisualObservationById(id, userId, personalityId) {
  const observationId = validId(id);
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  if (!observationId || !ownerId || !personaId) return null;

  return db.prepare(
    `SELECT id, userId, personalityId, content, modelDraft, sourceType, sourceModel,
            approvedAt, createdAt, recordKind, observedAt, expiresAt, confidence, context, subjectType
     FROM visual_observations
     WHERE id = ? AND userId = ? AND personalityId = ?`,
  ).get(observationId, ownerId, personaId) || null;
}

export function listVisualObservations(userId, personalityId, limit = 50) {
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  if (!ownerId || !personaId) return [];

  const boundedLimit = Math.min(100, Math.max(1, Number.parseInt(limit, 10) || 50));
  return db.prepare(
    `SELECT id, userId, personalityId, content, modelDraft, sourceType, sourceModel,
            approvedAt, createdAt, recordKind, observedAt, expiresAt, confidence, context, subjectType
     FROM visual_observations
     WHERE userId = ? AND personalityId = ?
       AND (expiresAt IS NULL OR expiresAt = '' OR datetime(expiresAt) > datetime('now'))
     ORDER BY createdAt DESC, id DESC
     LIMIT ?`,
  ).all(ownerId, personaId, boundedLimit);
}

export function getRelevantVisualObservations(userId, personalityId, query, limit = 3, queryEmbedding = null) {
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  const queryTokens = tokenize(query);
  if (!ownerId || !personaId || !queryTokens.size) return [];

  const observations = db.prepare(
    `SELECT id, content, createdAt, context, recordKind, observedAt, expiresAt, confidence, subjectType, embedding
     FROM visual_observations
     WHERE userId = ? AND personalityId = ?
       AND (expiresAt IS NULL OR expiresAt = '' OR datetime(expiresAt) > datetime('now'))
     ORDER BY createdAt DESC, id DESC
     LIMIT ?`,
  ).all(ownerId, personaId, MAX_RETRIEVAL_CANDIDATES);

  return observations
    .map((observation) => {
      const contentTokens = tokenize(`${observation.content} ${observation.context}`);
      let overlap = 0;
      for (const token of queryTokens) {
        if (contentTokens.has(token)) overlap += 1;
      }
      const lexicalScore = overlap / queryTokens.size;
      const semanticScore = Array.isArray(queryEmbedding) && queryEmbedding.length
        ? cosineSimilarity(queryEmbedding, parseEmbedding(observation.embedding))
        : null;
      const score = semanticScore === null
        ? lexicalScore
        : Math.max(0, semanticScore) * 0.75 + lexicalScore * 0.25;
      return { observation, score, lexicalScore, semanticScore };
    })
    .filter(({ score, lexicalScore, semanticScore }) => (
      lexicalScore > 0 || (semanticScore !== null && semanticScore >= 0.42) || score >= 0.42
    ))
    .sort((left, right) => right.score - left.score
      || String(right.observation.createdAt || "").localeCompare(String(left.observation.createdAt || ""))
      || right.observation.id - left.observation.id)
    .slice(0, Math.min(10, Math.max(1, Number.parseInt(limit, 10) || 3)))
    .map(({ observation }) => {
      const { embedding, ...publicObservation } = observation;
      return publicObservation;
    });
}

export function deleteVisualObservation(id, userId, personalityId) {
  const observationId = validId(id);
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  if (!observationId || !ownerId || !personaId) return false;

  const result = db.prepare(
    `DELETE FROM visual_observations
     WHERE id = ? AND userId = ? AND personalityId = ?`,
  ).run(observationId, ownerId, personaId);
  return Number(result.changes) > 0;
}
