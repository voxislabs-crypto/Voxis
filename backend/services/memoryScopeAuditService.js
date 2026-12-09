import db from "../db/db.js";
import { getAuthenticatedActor } from "../gatekeeper/authorization.js";
import { getPersonalityById } from "../models/personalityModel.js";

function safeLimit(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(100, Math.max(1, Math.floor(parsed))) : 50;
}

export function listLegacyMemoryScopeAudit({ req, personalityId = null, limit = 50 } = {}) {
  const actor = getAuthenticatedActor(req);
  if (!actor) return { ok: false, statusCode: 401, error: "Authentication required." };

  const scopedPersonalityId = personalityId == null || personalityId === "" ? null : Number(personalityId);
  if (scopedPersonalityId !== null) {
    if (!Number.isInteger(scopedPersonalityId) || scopedPersonalityId <= 0) {
      return { ok: false, statusCode: 400, error: "A valid personality id is required." };
    }
    if (!getPersonalityById(scopedPersonalityId, actor.localUserId)) {
      return { ok: false, statusCode: 404, error: "Personality not found." };
    }
  }

  const rowLimit = safeLimit(limit);
  const personalityRows = db.prepare(`
    SELECT
      'personality_memory' AS recordType,
      memory.id AS recordId,
      memory.personalityId AS targetId,
      persona.name AS targetName,
      memory.content,
      memory.memoryType,
      memory.importance,
      memory.scopeType,
      memory.scopeUserId,
      memory.sourceOccurredAt,
      memory.createdAt,
      candidate.candidateId,
      candidate.linkedCandidateCount,
      candidate.provenanceClass,
      candidate.sourceModality,
      candidate.sourceTurnId,
      candidate.evidenceSummary,
      candidate.lifecycleStatus,
      'Persona ownership is known, but the original user/persona scope was not recorded.' AS ambiguity
    FROM personality_memory AS memory
    INNER JOIN personalities AS persona ON persona.id = memory.personalityId
    LEFT JOIN (
      SELECT
        targetType,
        targetId,
        promotedMemoryId,
        COUNT(*) AS linkedCandidateCount,
        GROUP_CONCAT(candidateId) AS candidateId,
        GROUP_CONCAT(DISTINCT provenanceClass) AS provenanceClass,
        GROUP_CONCAT(DISTINCT sourceModality) AS sourceModality,
        GROUP_CONCAT(DISTINCT sourceTurnId) AS sourceTurnId,
        GROUP_CONCAT(DISTINCT evidenceSummary) AS evidenceSummary,
        GROUP_CONCAT(DISTINCT lifecycleStatus) AS lifecycleStatus
      FROM memory_candidates
      WHERE promotedMemoryId IS NOT NULL
      GROUP BY targetType, targetId, promotedMemoryId
    ) AS candidate
      ON candidate.targetType = 'personality'
      AND candidate.targetId = memory.personalityId
      AND candidate.promotedMemoryId = memory.id
    WHERE memory.scopeType = 'legacy_unscoped'
      AND persona.ownerId = ?
      AND (? IS NULL OR persona.id = ?)
    ORDER BY memory.importance DESC, memory.createdAt DESC, memory.id DESC
    LIMIT ?
  `).all(actor.localUserId, scopedPersonalityId, scopedPersonalityId, rowLimit);

  const userRows = db.prepare(`
    SELECT
      'user_memory' AS recordType,
      memory.id AS recordId,
      memory.userId AS targetId,
      user.displayName AS targetName,
      memory.content,
      memory.memoryType,
      memory.importance,
      memory.scopeType,
      memory.scopePersonalityId,
      memory.sourceOccurredAt,
      memory.createdAt,
      candidate.candidateId,
      candidate.linkedCandidateCount,
      candidate.provenanceClass,
      candidate.sourceModality,
      candidate.sourceTurnId,
      candidate.evidenceSummary,
      candidate.lifecycleStatus,
      'User ownership is known, but global-versus-persona scope was not recorded.' AS ambiguity
    FROM user_memory AS memory
    INNER JOIN users AS user ON user.id = memory.userId
    LEFT JOIN (
      SELECT
        targetType,
        targetId,
        promotedMemoryId,
        COUNT(*) AS linkedCandidateCount,
        GROUP_CONCAT(candidateId) AS candidateId,
        GROUP_CONCAT(DISTINCT provenanceClass) AS provenanceClass,
        GROUP_CONCAT(DISTINCT sourceModality) AS sourceModality,
        GROUP_CONCAT(DISTINCT sourceTurnId) AS sourceTurnId,
        GROUP_CONCAT(DISTINCT evidenceSummary) AS evidenceSummary,
        GROUP_CONCAT(DISTINCT lifecycleStatus) AS lifecycleStatus
      FROM memory_candidates
      WHERE promotedMemoryId IS NOT NULL
      GROUP BY targetType, targetId, promotedMemoryId
    ) AS candidate
      ON candidate.targetType = 'user'
      AND candidate.targetId = memory.userId
      AND candidate.promotedMemoryId = memory.id
    WHERE memory.scopeType = 'legacy_unscoped'
      AND memory.userId = ?
    ORDER BY memory.importance DESC, memory.createdAt DESC, memory.id DESC
    LIMIT ?
  `).all(actor.localUserId, rowLimit);

  const candidateRows = db.prepare(`
    SELECT
      'memory_candidate' AS recordType,
      candidate.candidateId AS recordId,
      candidate.targetId,
      candidate.promotedMemoryId,
      CASE WHEN candidate.targetType = 'personality' THEN persona.name ELSE user.displayName END AS targetName,
      candidate.targetType,
      candidate.content,
      candidate.memoryType,
      candidate.importance,
      candidate.scopeType,
      candidate.scopeUserId,
      candidate.scopePersonalityId,
      candidate.sourceOccurredAt,
      candidate.createdAt,
      candidate.candidateId,
      candidate.provenanceClass,
      candidate.sourceModality,
      candidate.sourceTurnId,
      candidate.evidenceSummary,
      candidate.lifecycleStatus,
      CASE
        WHEN candidate.targetType = 'personality'
          THEN 'Persona ownership is known, but candidate user/persona scope is absent.'
        ELSE 'User ownership is known, but candidate global-versus-persona scope is absent.'
      END AS ambiguity
    FROM memory_candidates AS candidate
    LEFT JOIN personalities AS persona
      ON candidate.targetType = 'personality' AND persona.id = candidate.targetId
    LEFT JOIN users AS user
      ON candidate.targetType = 'user' AND user.id = candidate.targetId
    WHERE candidate.scopeType = 'legacy_unscoped'
      AND (
        (candidate.targetType = 'user' AND candidate.targetId = ?)
        OR (candidate.targetType = 'personality' AND persona.ownerId = ?)
      )
      AND (? IS NULL OR (
        (candidate.targetType = 'personality' AND candidate.targetId = ?)
        OR (candidate.targetType = 'user' AND candidate.targetId = ?)
      ))
    ORDER BY candidate.createdAt DESC, candidate.candidateId DESC
    LIMIT ?
  `).all(actor.localUserId, actor.localUserId, scopedPersonalityId, scopedPersonalityId, actor.localUserId, rowLimit);

  const summary = {
    personalityMemoryCount: db.prepare(`
      SELECT COUNT(*) AS count
      FROM personality_memory AS memory
      INNER JOIN personalities AS persona ON persona.id = memory.personalityId
      WHERE memory.scopeType = 'legacy_unscoped'
        AND persona.ownerId = ?
        AND (? IS NULL OR persona.id = ?)
    `).get(actor.localUserId, scopedPersonalityId, scopedPersonalityId).count,
    userMemoryCount: db.prepare(`
      SELECT COUNT(*) AS count FROM user_memory
      WHERE userId = ? AND scopeType = 'legacy_unscoped'
    `).get(actor.localUserId).count,
    candidateCount: db.prepare(`
      SELECT COUNT(*) AS count
      FROM memory_candidates AS candidate
      LEFT JOIN personalities AS persona
        ON candidate.targetType = 'personality' AND persona.id = candidate.targetId
      WHERE candidate.scopeType = 'legacy_unscoped'
        AND (
          (candidate.targetType = 'user' AND candidate.targetId = ?)
          OR (candidate.targetType = 'personality' AND persona.ownerId = ?)
        )
        AND (? IS NULL OR (
          (candidate.targetType = 'personality' AND candidate.targetId = ?)
          OR (candidate.targetType = 'user' AND candidate.targetId = ?)
        ))
    `).get(actor.localUserId, actor.localUserId, scopedPersonalityId, scopedPersonalityId, actor.localUserId).count,
  };

  return {
    ok: true,
    summary,
    records: [...personalityRows, ...userRows, ...candidateRows],
    limit: rowLimit,
    readOnly: true,
    reassignmentPerformed: false,
  };
}
