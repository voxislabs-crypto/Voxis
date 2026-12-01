import db from "../db/db.js";

const MAX_OBSERVATION_CHARS = 500;
const MAX_RETRIEVAL_CANDIDATES = 100;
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

export function getVisualObservationById(id, userId, personalityId) {
  const observationId = validId(id);
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  if (!observationId || !ownerId || !personaId) return null;

  return db.prepare(
    `SELECT id, userId, personalityId, content, modelDraft, sourceType, sourceModel,
            approvedAt, createdAt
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
            approvedAt, createdAt
     FROM visual_observations
     WHERE userId = ? AND personalityId = ?
     ORDER BY createdAt DESC, id DESC
     LIMIT ?`,
  ).all(ownerId, personaId, boundedLimit);
}

export function getRelevantVisualObservations(userId, personalityId, query, limit = 3) {
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  const queryTokens = tokenize(query);
  if (!ownerId || !personaId || !queryTokens.size) return [];

  const observations = db.prepare(
    `SELECT id, content, createdAt
     FROM visual_observations
     WHERE userId = ? AND personalityId = ?
     ORDER BY createdAt DESC, id DESC
     LIMIT ?`,
  ).all(ownerId, personaId, MAX_RETRIEVAL_CANDIDATES);

  return observations
    .map((observation) => {
      const contentTokens = tokenize(observation.content);
      let overlap = 0;
      for (const token of queryTokens) {
        if (contentTokens.has(token)) overlap += 1;
      }
      return { observation, score: overlap / queryTokens.size };
    })
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score
      || String(right.observation.createdAt || "").localeCompare(String(left.observation.createdAt || ""))
      || right.observation.id - left.observation.id)
    .slice(0, Math.min(10, Math.max(1, Number.parseInt(limit, 10) || 3)))
    .map(({ observation }) => observation);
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
