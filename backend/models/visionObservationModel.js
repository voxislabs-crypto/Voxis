import { randomUUID } from "node:crypto";
import db from "../db/db.js";
import { createVisionObservation, validateVisionPerception } from "../services/visionObservation.js";

const WORKING_RETENTION_MS = 60 * 60 * 1000;

function validId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function createVisionMedia({
  userId,
  personalityId,
  id,
  relativePath,
  mimeType,
  byteSize,
  sha256,
  now = Date.now(),
}) {
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  if (!ownerId || !personaId) throw new Error("Valid user and personality ids are required.");
  if (typeof id !== "string" || !id || typeof relativePath !== "string" || !relativePath) {
    throw new Error("A valid vision media record is required.");
  }
  const expiresAt = new Date(now + WORKING_RETENTION_MS).toISOString();
  db.prepare(
    `INSERT INTO vision_media (
       id, userId, personalityId, relativePath, mimeType, byteSize, sha256, expiresAt
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    ownerId,
    personaId,
    relativePath,
    String(mimeType || "image/jpeg").slice(0, 100),
    Number(byteSize),
    String(sha256 || "").slice(0, 64),
    expiresAt,
  );
  return getVisionMedia(id, ownerId, personaId);
}

export function getVisionMedia(id, userId, personalityId) {
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  if (!ownerId || !personaId) return null;
  return db.prepare(
    `SELECT id, userId, personalityId, relativePath, mimeType, byteSize, sha256, createdAt, expiresAt
     FROM vision_media
     WHERE id = ? AND userId = ? AND personalityId = ?`,
  ).get(String(id || ""), ownerId, personaId) || null;
}

export function deleteVisionMediaRecord(id, userId, personalityId) {
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  if (!ownerId || !personaId) return null;
  const row = getVisionMedia(id, ownerId, personaId);
  if (!row) return null;
  db.prepare(
    `DELETE FROM vision_media WHERE id = ? AND userId = ? AND personalityId = ?`,
  ).run(String(id), ownerId, personaId);
  return row;
}

export function createVisionObservationRecord({
  userId,
  personalityId,
  observation,
  mediaId = null,
  now = Date.now(),
  expiresAt = new Date(now + WORKING_RETENTION_MS).toISOString(),
}) {
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  if (!ownerId || !personaId) throw new Error("Valid user and personality ids are required.");
  if (!observation || typeof observation !== "object" || Array.isArray(observation)) {
    throw new Error("A valid observation record is required.");
  }

  const id = randomUUID();
  const timestamp = new Date(now).toISOString();
  const perception = {
    sceneSummary: observation.sceneSummary,
    entities: observation.entities,
    actions: observation.actions,
    states: observation.states,
    relations: observation.relations,
    changeType: observation.changeType,
  };
  if (observation.sourceType !== "vision" || !validateVisionPerception(perception)) {
    throw new Error("The observation does not match the canonical vision schema.");
  }
  const record = createVisionObservation(perception, {
    observationId: id,
    timestamp,
    mediaId,
    model: observation.provenance?.model,
    provenance: observation.provenance,
  });
  if (Array.isArray(observation.links)) record.links = observation.links;
  if (Array.isArray(observation.embedding)) record.embedding = observation.embedding;

  db.prepare(
    `INSERT INTO vision_observation_records (
       id, userId, personalityId, mediaId, sourceType, tier, changeType,
       sceneSummary, recordJson, relevanceScore, relevanceReason, expiresAt
     ) VALUES (?, ?, ?, ?, ?, 'working', ?, ?, ?, 0.0, NULL, ?)`,
  ).run(
    id,
    ownerId,
    personaId,
    mediaId ? String(mediaId) : null,
    "vision",
    String(record.changeType || "new").slice(0, 32),
    String(record.sceneSummary || "").slice(0, 3000),
    JSON.stringify(record),
    expiresAt,
  );
  return getVisionObservationRecord(id, ownerId, personaId);
}

export function getVisionObservationRecord(id, userId, personalityId) {
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  if (!ownerId || !personaId) return null;
  const row = db.prepare(
    `SELECT id, userId, personalityId, mediaId, sourceType, tier, changeType,
            sceneSummary, recordJson, relevanceScore, relevanceReason, createdAt, expiresAt
     FROM vision_observation_records
     WHERE id = ? AND userId = ? AND personalityId = ?`,
  ).get(String(id || ""), ownerId, personaId);
  if (!row) return null;
  return {
    ...row,
    record: JSON.parse(row.recordJson),
  };
}

export function listWorkingVisionObservations(userId, personalityId, limit = 100) {
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  if (!ownerId || !personaId) return [];
  const boundedLimit = Math.min(200, Math.max(1, Number.parseInt(limit, 10) || 100));
  return db.prepare(
    `SELECT id, userId, personalityId, mediaId, sourceType, tier, changeType,
            sceneSummary, recordJson, relevanceScore, relevanceReason, createdAt, expiresAt
     FROM vision_observation_records
     WHERE userId = ? AND personalityId = ? AND tier = 'working'
       AND (expiresAt IS NULL OR datetime(expiresAt) > datetime('now'))
     ORDER BY createdAt DESC, id DESC
     LIMIT ?`,
  ).all(ownerId, personaId, boundedLimit).map((row) => ({
    ...row,
    record: JSON.parse(row.recordJson),
  }));
}

export function setVisionObservationRelevance(id, userId, personalityId, {
  score,
  reason = null,
  matchedOpenLoops = [],
  matchedMemoryIds = [],
}) {
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  const relevanceScore = Number(score);
  if (
    !ownerId || !personaId || !Number.isFinite(relevanceScore)
    || relevanceScore < 0 || relevanceScore > 1
  ) {
    throw new Error("Valid observation owner and relevance score are required.");
  }
  const existing = getVisionObservationRecord(id, ownerId, personaId);
  if (!existing) return null;
  const relevance = {
    score: relevanceScore,
    reason: reason == null ? null : String(reason).slice(0, 300),
    matchedOpenLoops: Array.isArray(matchedOpenLoops) ? matchedOpenLoops : [],
    matchedMemoryIds: Array.isArray(matchedMemoryIds) ? matchedMemoryIds : [],
  };
  const record = { ...existing.record, relevance };
  db.prepare(
    `UPDATE vision_observation_records
     SET relevanceScore = ?, relevanceReason = ?, recordJson = ?
     WHERE id = ? AND userId = ? AND personalityId = ?`,
  ).run(
    relevanceScore,
    relevance.reason,
    JSON.stringify(record),
    String(id),
    ownerId,
    personaId,
  );
  return { ...existing, relevanceScore, relevanceReason: relevance.reason, record };
}

export function listExpiredVisionObservationRecords(now = Date.now(), limit = 100) {
  const nowIso = new Date(now).toISOString();
  const boundedLimit = Math.min(500, Math.max(1, Number.parseInt(limit, 10) || 100));
  return db.prepare(
    `SELECT id, userId, personalityId, mediaId, expiresAt
     FROM vision_observation_records
     WHERE expiresAt IS NOT NULL AND datetime(expiresAt) <= datetime(?)
     ORDER BY expiresAt ASC, id ASC
     LIMIT ?`,
  ).all(nowIso, boundedLimit);
}

export function listExpiredVisionMedia(now = Date.now(), limit = 100) {
  const nowIso = new Date(now).toISOString();
  const boundedLimit = Math.min(500, Math.max(1, Number.parseInt(limit, 10) || 100));
  return db.prepare(
    `SELECT id, userId, personalityId, relativePath, expiresAt
     FROM vision_media
     WHERE expiresAt IS NOT NULL AND datetime(expiresAt) <= datetime(?)
       AND NOT EXISTS (
         SELECT 1 FROM vision_observation_records AS observation
         WHERE observation.mediaId = vision_media.id
           AND (observation.expiresAt IS NULL OR datetime(observation.expiresAt) > datetime(?))
       )
     ORDER BY expiresAt ASC, id ASC
     LIMIT ?`,
  ).all(nowIso, nowIso, boundedLimit);
}

export function deleteVisionObservationRecord(id, userId, personalityId) {
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  if (!ownerId || !personaId || typeof id !== "string" || !id.trim()) return false;
  const result = db.prepare(
    `DELETE FROM vision_observation_records
     WHERE id = ? AND userId = ? AND personalityId = ?`,
  ).run(id, ownerId, personaId);
  return Number(result.changes) > 0;
}
