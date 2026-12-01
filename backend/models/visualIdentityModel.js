import db from "../db/db.js";

export const MAX_VISUAL_IDENTITY_SAMPLES = 5;
export const FACE_DESCRIPTOR_SIZE = 128;

function validId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function normalizeFaceDescriptor(value) {
  if (!Array.isArray(value) || value.length !== FACE_DESCRIPTOR_SIZE) {
    return null;
  }

  const descriptor = value.map(Number);
  if (descriptor.some((item) => !Number.isFinite(item) || item < -2 || item > 2)) {
    return null;
  }
  return descriptor;
}

function sampleCount(userId) {
  return Number(db.prepare(
    `SELECT COUNT(*) AS count
     FROM visual_identity_samples
     WHERE userId = ? AND profileType = 'self'`,
  ).get(userId)?.count || 0);
}

export function listSelfVisualIdentitySamples(userId) {
  const ownerId = validId(userId);
  if (!ownerId) return [];

  return db.prepare(
    `SELECT id, descriptorJson, consentAt, createdAt
     FROM visual_identity_samples
     WHERE userId = ? AND profileType = 'self'
     ORDER BY createdAt ASC, id ASC`,
  ).all(ownerId).map((row) => {
    let descriptor;
    try {
      descriptor = JSON.parse(row.descriptorJson);
    } catch (error) {
      throw new Error(`Visual identity sample ${row.id} has invalid descriptor data.`, { cause: error });
    }

    const normalized = normalizeFaceDescriptor(descriptor);
    if (!normalized) {
      throw new Error(`Visual identity sample ${row.id} has an invalid face descriptor.`);
    }

    return {
      id: row.id,
      descriptor: normalized,
      consentAt: row.consentAt,
      createdAt: row.createdAt,
    };
  });
}

export function createSelfVisualIdentitySample({
  userId,
  descriptor,
  imagePath,
  consentAt = new Date().toISOString(),
}) {
  const ownerId = validId(userId);
  const normalized = normalizeFaceDescriptor(descriptor);
  if (!ownerId) throw new Error("A valid user id is required.");
  if (!normalized) throw new Error("A valid 128-value face descriptor is required.");
  if (!/^profiles\/self\/[0-9a-f-]{36}\.jpg$/.test(String(imagePath || ""))) {
    throw new Error("A valid local self-reference image path is required.");
  }

  if (sampleCount(ownerId) >= MAX_VISUAL_IDENTITY_SAMPLES) {
    const error = new Error(`A self profile can have at most ${MAX_VISUAL_IDENTITY_SAMPLES} reference images.`);
    error.statusCode = 409;
    throw error;
  }

  const result = db.prepare(
    `INSERT INTO visual_identity_samples (
       userId, profileType, descriptorJson, imagePath, consentAt
     ) VALUES (?, 'self', ?, ?, ?)`,
  ).run(ownerId, JSON.stringify(normalized), imagePath, String(consentAt));

  return {
    id: result.lastInsertRowid,
    userId: ownerId,
    descriptor: normalized,
    consentAt: String(consentAt),
  };
}

export function getSelfVisualIdentityImagePaths(userId) {
  const ownerId = validId(userId);
  if (!ownerId) return [];

  return db.prepare(
    `SELECT id, imagePath
     FROM visual_identity_samples
     WHERE userId = ? AND profileType = 'self'
     ORDER BY id ASC`,
  ).all(ownerId);
}

export function deleteSelfVisualIdentitySamples(userId, sampleIds) {
  const ownerId = validId(userId);
  const ids = Array.isArray(sampleIds)
    ? [...new Set(sampleIds.map(validId).filter(Boolean))]
    : [];
  if (!ownerId || !ids.length) return 0;

  const remove = db.transaction(() => {
    const statement = db.prepare(
      `DELETE FROM visual_identity_samples
       WHERE id = ? AND userId = ? AND profileType = 'self'`,
    );
    for (const id of ids) statement.run(id, ownerId);
  });
  remove();
  return ids.length;
}
