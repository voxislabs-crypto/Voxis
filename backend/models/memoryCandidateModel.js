import { createHash } from "node:crypto";
import db from "../db/db.js";
import { createMemoryCandidate, normalizeCandidateContent } from "../types/memoryCandidateContract.js";

export function buildMemoryCandidateDuplicateHash({
  targetType,
  targetId,
  scopeType,
  scopePersonalityId,
  scopeUserId,
  memoryType,
  content,
}) {
  const canonical = JSON.stringify([
    String(targetType || ""),
    Number(targetId) || 0,
    String(scopeType || "legacy_unscoped"),
    Number(scopePersonalityId) || null,
    Number(scopeUserId) || null,
    String(memoryType || "note").trim().toLowerCase(),
    normalizeCandidateContent(content),
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

export function getMemoryCandidate(candidateId, database = db) {
  if (typeof candidateId !== "string" || !candidateId.trim()) return null;
  return database.prepare(`
    SELECT * FROM memory_candidates WHERE candidateId = ?
  `).get(candidateId) || null;
}

export function findMemoryCandidateDuplicate(candidate, database = db) {
  if (!candidate?.targetType || !candidate?.targetId) return null;
  return database.prepare(`
    SELECT * FROM memory_candidates
    WHERE targetType = ? AND targetId = ? AND duplicateHash = ?
      AND scopeType = ?
      AND scopePersonalityId IS ?
      AND scopeUserId IS ?
      AND LOWER(TRIM(memoryType)) = LOWER(TRIM(?))
      AND lifecycleStatus IN ('pending', 'promotion_failed', 'approved', 'compatibility_bypassed')
    ORDER BY createdAt ASC, candidateId ASC
    LIMIT 1
  `).get(
    candidate.targetType,
    candidate.targetId,
    candidate.duplicateHash,
    candidate.scopeType,
    candidate.scopePersonalityId,
    candidate.scopeUserId,
    String(candidate.memoryType || "note").trim().toLowerCase(),
  ) || null;
}

export function insertMemoryCandidate(input, database = db) {
  const candidate = createMemoryCandidate(input);
  const duplicateHash = buildMemoryCandidateDuplicateHash(candidate);
  const existing = findMemoryCandidateDuplicate({ ...candidate, duplicateHash }, database);
  if (existing) return { candidate: existing, duplicate: true };

  database.prepare(`
    INSERT INTO memory_candidates (
      candidateId, targetType, targetId, content, normalizedContent, memoryType,
      importance, sourceModality, sourceTurnId, extractorName, extractorVersion,
      confidence, provenanceClass, evidenceSummary, lifecycleStatus,
      promotedMemoryId, retryCount, lastError, createdAt, resolvedAt, duplicateHash,
      scopeType, scopePersonalityId, scopeUserId, sourceOccurredAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    candidate.candidateId,
    candidate.targetType,
    candidate.targetId,
    candidate.content,
    candidate.normalizedContent,
    String(candidate.memoryType || "note").trim().toLowerCase(),
    candidate.importance,
    candidate.sourceModality,
    candidate.sourceTurnId ?? null,
    candidate.extractorName,
    candidate.extractorVersion,
    candidate.confidence,
    candidate.provenanceClass,
    candidate.evidenceSummary,
    candidate.lifecycleStatus,
    candidate.promotedMemoryId,
    candidate.retryCount,
    candidate.lastError || "",
    candidate.createdAt,
    null,
    duplicateHash,
    candidate.scopeType,
    candidate.scopePersonalityId,
    candidate.scopeUserId,
    candidate.sourceOccurredAt,
  );

  return { candidate: getMemoryCandidate(candidate.candidateId, database), duplicate: false };
}

export function updateMemoryCandidateLifecycle(candidateId, lifecycleStatus, patch = {}) {
  if (typeof candidateId !== "string" || !candidateId.trim()) return false;
  const allowed = new Set([
    "pending",
    "promotion_failed",
    "approved",
    "rejected",
    "compatibility_bypassed",
    "compatibility_failed",
  ]);
  if (!allowed.has(lifecycleStatus)) throw new TypeError(`Unknown memory candidate lifecycle status: ${lifecycleStatus}`);

  const resolvedAt = ["approved", "rejected", "compatibility_bypassed", "compatibility_failed"].includes(lifecycleStatus)
    ? new Date().toISOString()
    : null;
  const result = db.prepare(`
    UPDATE memory_candidates
    SET lifecycleStatus = ?, promotedMemoryId = ?, retryCount = ?, lastError = ?, resolvedAt = COALESCE(?, resolvedAt)
    WHERE candidateId = ?
  `).run(
    lifecycleStatus,
    Number.isInteger(patch.promotedMemoryId) && patch.promotedMemoryId > 0 ? patch.promotedMemoryId : null,
    Number.isInteger(patch.retryCount) && patch.retryCount >= 0 ? patch.retryCount : 0,
    typeof patch.lastError === "string" ? patch.lastError.slice(0, 1000) : "",
    resolvedAt,
    candidateId,
  );
  return result.changes === 1;
}

export function conditionalApproveMemoryCandidate(candidateId, targetType, targetId, promotedMemoryId, database = db) {
  const resolvedAt = new Date().toISOString();
  const result = database.prepare(`
    UPDATE memory_candidates
    SET lifecycleStatus = 'approved', promotedMemoryId = ?, resolvedAt = ?, lastError = ''
    WHERE candidateId = ?
      AND targetType = ?
      AND targetId = ?
      AND lifecycleStatus IN ('pending', 'promotion_failed')
  `).run(promotedMemoryId, resolvedAt, candidateId, targetType, targetId);
  return result.changes === 1;
}

export function conditionalRejectMemoryCandidate(candidateId, targetType, targetId, database = db) {
  const resolvedAt = new Date().toISOString();
  const result = database.prepare(`
    UPDATE memory_candidates
    SET lifecycleStatus = 'rejected', promotedMemoryId = NULL, resolvedAt = ?, lastError = ''
    WHERE candidateId = ?
      AND targetType = ?
      AND targetId = ?
      AND lifecycleStatus IN ('pending', 'promotion_failed')
  `).run(resolvedAt, candidateId, targetType, targetId);
  return result.changes === 1;
}

export function recordPromotionFailure(candidateId, targetType, targetId, error, database = db) {
  const candidate = getMemoryCandidate(candidateId, database);
  const retryCount = candidate ? Number(candidate.retryCount) + 1 : 1;
  const result = database.prepare(`
    UPDATE memory_candidates
    SET lifecycleStatus = 'promotion_failed', retryCount = ?, lastError = ?, resolvedAt = NULL
    WHERE candidateId = ?
      AND targetType = ?
      AND targetId = ?
      AND lifecycleStatus IN ('pending', 'promotion_failed')
  `).run(retryCount, String(error?.message || error || "Promotion failed.").slice(0, 1000), candidateId, targetType, targetId);
  return result.changes === 1;
}

export function conditionalCompatibilityMemoryCandidate(candidateId, targetType, targetId, lifecycleStatus, promotedMemoryId, database = db) {
  if (!["compatibility_bypassed", "compatibility_failed"].includes(lifecycleStatus)) {
    throw new TypeError(`Invalid compatibility lifecycle status: ${lifecycleStatus}`);
  }
  const resolvedAt = lifecycleStatus === "compatibility_bypassed" ? new Date().toISOString() : null;
  const result = database.prepare(`
    UPDATE memory_candidates
    SET lifecycleStatus = ?, promotedMemoryId = ?, resolvedAt = ?, lastError = ''
    WHERE candidateId = ?
      AND targetType = ?
      AND targetId = ?
      AND lifecycleStatus IN ('pending', 'promotion_failed', 'compatibility_failed')
  `).run(lifecycleStatus, promotedMemoryId, resolvedAt, candidateId, targetType, targetId);
  return result.changes === 1;
}

export function getCandidateDuplicateHash(candidate) {
  return buildMemoryCandidateDuplicateHash(candidate);
}
