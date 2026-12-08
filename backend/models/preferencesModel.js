// ---------------------------------------------------------------------------
// Persona Preference Memory Model
//
// Each persona maintains a persistent table of emotional preferences:
//   - What they love / like / find exciting
//   - What they hate / dislike / find annoying / offending / boring
//
// These preferences are matched against user messages each turn and feed a
// dedicated VAD delta into the mood engine, ensuring that villains stay angry
// when their triggers are hit and warm characters genuinely light up over their
// favorite topics.
// ---------------------------------------------------------------------------

import db from "../db/db.js";

// Valid preference type values.
export const PREF_TYPES = new Set([
  "loves",
  "likes",
  "excites",
  "hates",
  "dislikes",
  "annoys",
  "offends",
  "bores",
]);

// Positive vs negative classification maps.
export const POSITIVE_PREF_TYPES = new Set(["loves", "likes", "excites"]);
export const NEGATIVE_PREF_TYPES = new Set(["hates", "dislikes", "annoys", "offends", "bores"]);

// Maximum number of preference entries to retain per persona.
const PREFS_MAX = 80;

function normalizeRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    personalityId: row.personalityId,
    prefType: row.prefType,
    content: row.content,
    importance: row.importance,
    source: row.source,
    scopeType: row.scopeType || "legacy_unscoped",
    scopeUserId: row.scopeUserId ?? null,
    triggerCount: Number(row.triggerCount || 0),
    lastTriggeredAt: row.lastTriggeredAt || "",
    updatedAt: row.updatedAt || row.createdAt,
    createdAt: row.createdAt,
  };
}

function tokenize(text) {
  return (String(text || "").toLowerCase().match(/[a-z0-9]{3,}/g) || []);
}

function lexicalOverlapScore(a, b) {
  const aTokens = new Set(tokenize(a));
  const bTokens = new Set(tokenize(b));
  if (!aTokens.size || !bTokens.size) return 0;

  let overlap = 0;
  for (const token of aTokens) {
    if (bTokens.has(token)) overlap += 1;
  }
  return (2 * overlap) / (aTokens.size + bTokens.size);
}

function isPositiveType(type) {
  return POSITIVE_PREF_TYPES.has(type);
}

function isNegativeType(type) {
  return NEGATIVE_PREF_TYPES.has(type);
}

function isConflictingTypePair(a, b) {
  return (isPositiveType(a) && isNegativeType(b)) || (isNegativeType(a) && isPositiveType(b));
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

function getVisiblePreferenceScope(userId, includeQuarantined = false) {
  if (includeQuarantined) return null;
  const parsedUserId = Number(userId);
  if (!Number.isInteger(parsedUserId) || parsedUserId <= 0) {
    return { sql: "scopeType = 'persona_global'", params: [] };
  }
  return {
    sql: "(scopeType = 'persona_global' OR (scopeType = 'persona_user' AND scopeUserId = ?))",
    params: [parsedUserId],
  };
}

export function getPersonaPreferences(personalityId, { userId, includeQuarantined = false } = {}) {
  const scope = getVisiblePreferenceScope(userId, includeQuarantined);
  const scopeClause = scope ? `AND ${scope.sql}` : "";
  return db
    .prepare(
      `SELECT id, personalityId, prefType, content, importance, source, scopeType, scopeUserId, createdAt, updatedAt, lastTriggeredAt, triggerCount
       FROM persona_preferences
       WHERE personalityId = ?
       ${scopeClause}
       ORDER BY importance DESC, id DESC`,
    )
    .all(personalityId, ...(scope?.params || []))
    .map(normalizeRow);
}

export function getPersonaPreferencesByType(personalityId, prefType, { userId, includeQuarantined = false } = {}) {
  const scope = getVisiblePreferenceScope(userId, includeQuarantined);
  const scopeClause = scope ? `AND ${scope.sql}` : "";
  return db
    .prepare(
      `SELECT id, personalityId, prefType, content, importance, source, scopeType, scopeUserId, createdAt, updatedAt, lastTriggeredAt, triggerCount
       FROM persona_preferences
       WHERE personalityId = ? AND prefType = ?
       ${scopeClause}
       ORDER BY importance DESC, id DESC`,
    )
    .all(personalityId, prefType, ...(scope?.params || []))
    .map(normalizeRow);
}

// ---------------------------------------------------------------------------
// Write — upsert by (personalityId + content) to avoid duplicates.
// If the same content already exists, raise importance if the new value is higher.
// ---------------------------------------------------------------------------

export function upsertPersonaPreference(
  personalityId,
  prefType,
  content,
  importance = 7,
  source = "learned",
  { userId } = {},
) {
  const normalizedContent = String(content || "").trim().slice(0, 300);
  if (!normalizedContent) return null;

  const safePrefType = PREF_TYPES.has(prefType) ? prefType : "likes";
  const safeImportance = Math.min(10, Math.max(1, Number(importance) || 7));
  const safeSource = source === "explicit" ? "explicit" : "learned";
  const scopeType = safeSource === "explicit" ? "persona_global" : "persona_user";
  const scopeUserId = safeSource === "explicit" ? null : Number(userId);
  if (scopeType === "persona_user" && (!Number.isInteger(scopeUserId) || scopeUserId <= 0)) {
    throw new Error("A user ID is required for interaction-learned persona preferences");
  }

  const existing = db
    .prepare(
      `SELECT id, importance, prefType
       FROM persona_preferences
       WHERE personalityId = ? AND content = ? AND scopeType = ? AND scopeUserId IS ?`,
    )
    .get(personalityId, normalizedContent, scopeType, scopeUserId);

  if (existing) {
    // Update prefType + importance if either changed to something higher-priority.
    const shouldUpdate =
      safeImportance > existing.importance || existing.prefType !== safePrefType;
    if (shouldUpdate) {
      db.prepare(
        `UPDATE persona_preferences
         SET prefType = ?, importance = ?, updatedAt = CURRENT_TIMESTAMP
         WHERE id = ?`,
      ).run(safePrefType, Math.max(safeImportance, existing.importance), existing.id);
    } else {
      db.prepare(
        `UPDATE persona_preferences
         SET updatedAt = CURRENT_TIMESTAMP
         WHERE id = ?`,
      ).run(existing.id);
    }
    return existing.id;
  }

  // Conflict/merge pass: if content is lexically very similar, prefer a single
  // canonical row and resolve type conflicts using weighted importance.
  const similar = db
    .prepare(
      `SELECT id, prefType, importance, content
       FROM persona_preferences
       WHERE personalityId = ? AND scopeType = ? AND scopeUserId IS ?
       ORDER BY importance DESC, id DESC`,
    )
    .all(personalityId, scopeType, scopeUserId)
    .map((row) => ({ ...row, score: lexicalOverlapScore(row.content, normalizedContent) }))
    .filter((row) => row.score >= 0.62)
    .sort((left, right) => right.score - left.score || right.importance - left.importance);

  const bestSimilar = similar[0];
  if (bestSimilar) {
    const mergedImportance = Math.min(10, Math.max(safeImportance, Number(bestSimilar.importance) || 7));
    if (isConflictingTypePair(bestSimilar.prefType, safePrefType)) {
      if (safeImportance >= Number(bestSimilar.importance || 0)) {
        db.prepare(
          `UPDATE persona_preferences
           SET prefType = ?, importance = ?, content = ?, updatedAt = CURRENT_TIMESTAMP
           WHERE id = ?`,
        ).run(safePrefType, mergedImportance, normalizedContent, bestSimilar.id);
      } else {
        db.prepare(
          `UPDATE persona_preferences
           SET importance = ?, updatedAt = CURRENT_TIMESTAMP
           WHERE id = ?`,
        ).run(mergedImportance, bestSimilar.id);
      }
      return bestSimilar.id;
    }

    db.prepare(
      `UPDATE persona_preferences
       SET importance = ?, updatedAt = CURRENT_TIMESTAMP
       WHERE id = ?`,
    ).run(mergedImportance, bestSimilar.id);
    return bestSimilar.id;
  }

  const result = db
    .prepare(
      `INSERT INTO persona_preferences (personalityId, prefType, content, importance, source, scopeType, scopeUserId, triggerCount, lastTriggeredAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, '', CURRENT_TIMESTAMP)`,
    )
    .run(personalityId, safePrefType, normalizedContent, safeImportance, safeSource, scopeType, scopeUserId);

  return result.lastInsertRowid;
}

// ---------------------------------------------------------------------------
// Prune — keep only the top-N most important preferences per persona.
// ---------------------------------------------------------------------------

export function prunePersonaPreferences(personalityId, max = PREFS_MAX, { userId } = {}) {
  const parsedUserId = Number(userId);
  if (!Number.isInteger(parsedUserId) || parsedUserId <= 0) return 0;
  const scopeClause = "AND scopeType = 'persona_user' AND scopeUserId = ?";
  const scopeParams = [parsedUserId];
  const ids = db
    .prepare(
      `SELECT id FROM persona_preferences
       WHERE personalityId = ?
       ${scopeClause}
       ORDER BY importance DESC, id DESC
       LIMIT -1 OFFSET ?`,
    )
    .all(personalityId, ...scopeParams, max)
    .map((row) => row.id);

  if (ids.length === 0) return 0;

  const placeholders = ids.map(() => "?").join(",");
  db.prepare(
    `DELETE FROM persona_preferences WHERE id IN (${placeholders})`,
  ).run(...ids);
  return ids.length;
}

export function reinforcePersonaPreferences(preferenceIds = [], step = 1, { userId } = {}) {
  const ids = Array.isArray(preferenceIds)
    ? [...new Set(preferenceIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  if (!ids.length) return 0;
  const parsedUserId = Number(userId);
  if (!Number.isInteger(parsedUserId) || parsedUserId <= 0) return 0;

  const placeholders = ids.map(() => "?").join(",");
  const safeStep = Math.max(1, Math.min(2, Number(step) || 1));
  const scopedResult = db.prepare(
    `UPDATE persona_preferences
     SET importance = MIN(10, importance + ?),
         triggerCount = COALESCE(triggerCount, 0) + 1,
         lastTriggeredAt = CURRENT_TIMESTAMP,
         updatedAt = CURRENT_TIMESTAMP
     WHERE id IN (${placeholders})
       AND scopeType = 'persona_user' AND scopeUserId = ?`,
  ).run(safeStep, ...ids, parsedUserId);
  return Number(scopedResult.changes || 0);
}

export function decayPersonaPreferences(personalityId, {
  idleDays = 14,
  minImportance = 4,
  decayStep = 1,
  userId,
} = {}) {
  const safeDays = Math.max(3, Math.min(90, Number(idleDays) || 14));
  const safeMin = Math.max(1, Math.min(9, Number(minImportance) || 4));
  const safeStep = Math.max(1, Math.min(2, Number(decayStep) || 1));
  const cutoff = `-${safeDays} days`;
  const parsedUserId = Number(userId);
  if (!Number.isInteger(parsedUserId) || parsedUserId <= 0) return 0;

  const result = db.prepare(
    `UPDATE persona_preferences
     SET importance = MAX(?, importance - ?),
         updatedAt = CURRENT_TIMESTAMP
     WHERE personalityId = ?
       AND scopeType = 'persona_user' AND scopeUserId = ?
       AND importance > ?
       AND (
         (lastTriggeredAt IS NOT NULL AND lastTriggeredAt != '' AND datetime(lastTriggeredAt) <= datetime('now', ?))
         OR
         ((lastTriggeredAt IS NULL OR lastTriggeredAt = '') AND datetime(createdAt) <= datetime('now', ?))
       )`,
  ).run(
    safeMin,
    safeStep,
    personalityId,
    parsedUserId,
    safeMin,
    cutoff,
    cutoff,
  );

  return Number(result.changes || 0);
}

// ---------------------------------------------------------------------------
// Delete / Update — for manual management via API
// ---------------------------------------------------------------------------

export function updatePersonaPreference(id, { prefType, content, importance }) {
  const safePrefType = PREF_TYPES.has(prefType) ? prefType : undefined;
  const row = db
    .prepare(`SELECT id FROM persona_preferences WHERE id = ?`)
    .get(id);
  if (!row) return null;

  const updates = [];
  const params = [];

  if (safePrefType) {
    updates.push("prefType = ?");
    params.push(safePrefType);
  }
  if (content && typeof content === "string" && content.trim()) {
    updates.push("content = ?");
    params.push(content.trim().slice(0, 300));
  }
  if (importance !== undefined) {
    updates.push("importance = ?");
    params.push(Math.min(10, Math.max(1, Number(importance) || 7)));
  }

  if (updates.length === 0) return null;

  params.push(id);
  db.prepare(
    `UPDATE persona_preferences SET ${updates.join(", ")} WHERE id = ?`,
  ).run(...params);

  return db
    .prepare(`SELECT id, personalityId, prefType, content, importance, source, scopeType, scopeUserId, createdAt, updatedAt, lastTriggeredAt, triggerCount FROM persona_preferences WHERE id = ?`)
    .get(id);
}

export function getPersonaPreferenceById(id) {
  const preferenceId = Number(id);
  if (!Number.isInteger(preferenceId) || preferenceId <= 0) return null;
  return normalizeRow(
    db.prepare(
      `SELECT id, personalityId, prefType, content, importance, source, scopeType, scopeUserId, createdAt, updatedAt, lastTriggeredAt, triggerCount
       FROM persona_preferences WHERE id = ?`,
    ).get(preferenceId),
  );
}

export function deletePersonaPreference(id) {
  db.prepare(`DELETE FROM persona_preferences WHERE id = ?`).run(id);
}
