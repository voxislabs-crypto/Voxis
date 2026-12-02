import { randomUUID } from "node:crypto";
import db from "../db/db.js";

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
}) {
  const ownerId = validId(userId);
  const personaId = validId(personalityId);
  if (!ownerId || !personaId) throw new Error("Valid user and personality ids are required.");
  if (!observation || typeof observation !== "object" || Array.isArray(observation)) {
    throw new Error("A valid observation record is required.");
  }

  const id = randomUUID();
  const expiresAt = new Date(now + WORKING_RETENTION_MS).toISOString();
  const timestamp = new Date(now).toISOString();
  const record = {
    ...observation,
    observationId: id,
    timestamp,
    mediaId: mediaId ? String(mediaId) : null,
    provenance: {
      ...(observation.provenance || {}),
      generatedAt: timestamp,
    },
  };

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
