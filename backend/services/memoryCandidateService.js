import db from "../db/db.js";
import {
  conditionalApproveMemoryCandidate,
  conditionalCompatibilityMemoryCandidate,
  conditionalRejectMemoryCandidate,
  getMemoryCandidate,
  insertMemoryCandidate,
  recordPromotionFailure,
  findMemoryCandidateDuplicate,
} from "../models/memoryCandidateModel.js";
import { upsertMemoryFact, upsertMemoryFactWithEmbedding } from "../models/memoryModel.js";
import { upsertUserMemory, upsertUserMemoryWithEmbedding } from "../models/userMemoryModel.js";
import { getPersonalityById } from "../models/personalityModel.js";
import { getAuthenticatedActor, isAdminActor } from "../gatekeeper/authorization.js";
import { createMemoryCandidate, normalizeCandidateContent } from "../types/memoryCandidateContract.js";
import { isMemoryCandidateReviewEnabled } from "./dualRegulatorFlags.js";

function normalizeError(error) {
  return String(error?.message || error || "Memory candidate operation failed.").slice(0, 1000);
}

function authorizeCandidate(req, candidate) {
  const actor = getAuthenticatedActor(req);
  if (!actor) return { ok: false, statusCode: 401, error: "Authentication required." };

  if (candidate.targetType === "personality") {
    if (candidate.scopeUserId != null && Number(candidate.scopeUserId) !== actor.localUserId) {
      return { ok: false, statusCode: 404, error: "Candidate target not found." };
    }
    if (candidate.scopePersonalityId != null && Number(candidate.scopePersonalityId) !== Number(candidate.targetId)) {
      return { ok: false, statusCode: 404, error: "Candidate target not found." };
    }
    const ownedPersonality = getPersonalityById(candidate.targetId, actor.localUserId);
    if (!ownedPersonality) {
      if (!isAdminActor(req)) {
        return { ok: false, statusCode: 404, error: "Candidate target not found." };
      }
      const existingPersonality = getPersonalityById(candidate.targetId, null);
      if (!existingPersonality) {
        return { ok: false, statusCode: 404, error: "Candidate target not found." };
      }
    }
    return { ok: true, actor };
  }

  if (candidate.targetType === "user") {
    if (candidate.scopeUserId != null && Number(candidate.scopeUserId) !== actor.localUserId) {
      return { ok: false, statusCode: 404, error: "Candidate target not found." };
    }
    if (candidate.scopePersonalityId != null && !getPersonalityById(candidate.scopePersonalityId, actor.localUserId)) {
      return { ok: false, statusCode: 404, error: "Candidate target not found." };
    }
    if (candidate.targetId !== actor.localUserId && !isAdminActor(req)) {
      return { ok: false, statusCode: 404, error: "Candidate target not found." };
    }
    return { ok: true, actor };
  }

  return { ok: false, statusCode: 400, error: "Invalid memory candidate target." };
}

function findDurableDuplicate(candidate, database = db) {
  const normalizedContent = normalizeCandidateContent(candidate.content);
  const rows = candidate.targetType === "personality"
    ? database.prepare(`
        SELECT id, memoryType, content
        FROM personality_memory
        WHERE personalityId = ? AND scopeType = ? AND scopeUserId IS ?
      `).all(candidate.targetId, candidate.scopeType, candidate.scopeUserId)
    : database.prepare(`
        SELECT id, memoryType, content
        FROM user_memory
        WHERE userId = ? AND scopeType = ? AND scopePersonalityId IS ?
      `).all(candidate.targetId, candidate.scopeType, candidate.scopePersonalityId);

  const match = rows.find((row) => (
    String(row.memoryType || "note").trim().toLowerCase() === String(candidate.memoryType || "note").trim().toLowerCase()
    && normalizeCandidateContent(row.content) === normalizedContent
  ));
  return match ? Number(match.id) : null;
}

function promotionImportance(candidate) {
  const requested = Number(candidate?.importance) || 5;
  return candidate?.provenanceClass === "explicit"
    ? Math.min(10, Math.max(1, requested))
    : Math.min(8, Math.max(1, requested));
}

function legacyPromote(candidate, database = db) {
  const durableImportance = promotionImportance(candidate);
  if (candidate.targetType === "personality") {
  const existing = database.prepare(`
      SELECT id, importance FROM personality_memory
      WHERE personalityId = ? AND scopeType = ? AND scopeUserId IS ?
        AND LOWER(TRIM(memoryType)) = LOWER(TRIM(?)) AND content = ?
      LIMIT 1
    `).get(
      candidate.targetId,
      candidate.scopeType,
      candidate.scopeUserId,
      candidate.memoryType.toLowerCase(),
      candidate.content,
    );
  if (existing) {
    if (durableImportance > existing.importance) {
      database.prepare(`
        UPDATE personality_memory
        SET importance = ?, enabled = 1, updatedAt = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(durableImportance, existing.id);
    }
    return Number(existing.id);
  }
  const result = database.prepare(`
      INSERT INTO personality_memory (
        personalityId, memoryType, content, importance, scopeType, scopeUserId, sourceOccurredAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      candidate.targetId,
      candidate.memoryType,
      candidate.content,
      durableImportance,
      candidate.scopeType,
      candidate.scopeUserId,
      candidate.sourceOccurredAt,
    );
  return Number(result.lastInsertRowid);
  }
  const existing = database.prepare(`
      SELECT id, importance FROM user_memory
      WHERE userId = ? AND scopeType = ? AND scopePersonalityId IS ?
        AND LOWER(TRIM(memoryType)) = LOWER(TRIM(?)) AND content = ?
      LIMIT 1
    `).get(
      candidate.targetId,
      candidate.scopeType,
      candidate.scopePersonalityId,
      candidate.memoryType.toLowerCase(),
      candidate.content,
    );
  if (existing) {
    if (durableImportance > existing.importance) {
      database.prepare(`
        UPDATE user_memory
        SET importance = ?, updatedAt = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(durableImportance, existing.id);
    }
    return Number(existing.id);
  }
  const result = database.prepare(`
      INSERT INTO user_memory (
        userId, memoryType, content, importance, scopeType, scopePersonalityId, sourceOccurredAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      candidate.targetId,
      candidate.memoryType,
      candidate.content,
      durableImportance,
      candidate.scopeType,
      candidate.scopePersonalityId,
      candidate.sourceOccurredAt,
    );
  return Number(result.lastInsertRowid);
}

async function refreshEmbedding(candidate, promotedMemoryId, database = db) {
  const durableImportance = promotionImportance(candidate);
  if (database !== db) return;
  try {
    if (candidate.targetType === "personality") {
      await upsertMemoryFactWithEmbedding(
        candidate.targetId,
        candidate.content,
        candidate.memoryType,
        durableImportance,
        { userId: candidate.scopeUserId, sourceOccurredAt: candidate.sourceOccurredAt },
      );
    } else {
      await upsertUserMemoryWithEmbedding(
        candidate.targetId,
        candidate.content,
        candidate.memoryType,
        durableImportance,
        {
          personalityId: candidate.scopePersonalityId,
          scopeType: candidate.scopeType,
          sourceOccurredAt: candidate.sourceOccurredAt,
        },
      );
    }
  } catch {
    // Embedding generation is additive and must not reverse promotion.
  }
}

export function stageMemoryCandidate(input, options = {}) {
  const reviewEnabled = isMemoryCandidateReviewEnabled();
  // Unknown claims and high-importance inferences remain reviewable even
  // when the optional review experiment is off. Lower-importance inferences
  // may be learned, but promotionImportance() keeps them below anchor status.
  const provenanceClass = String(input?.provenanceClass || "inferred").trim().toLowerCase();
  const requestedImportance = Number(input?.importance) || 5;
  const requiresReview = reviewEnabled
    || provenanceClass === "unknown"
    || (provenanceClass === "inferred" && requestedImportance >= 9);
  let staged;

  try {
    staged = insertMemoryCandidate(input);
  } catch (error) {
    if (requiresReview || provenanceClass !== "explicit") {
      return { ok: false, lifecycleStatus: "compatibility_failed", reason: "candidate_staging_failed", error: normalizeError(error) };
    }

    try {
      const compatibilityCandidate = createMemoryCandidate({
        ...input,
        lifecycleStatus: "pending",
      });
      const memoryId = legacyPromote(compatibilityCandidate);
      if (!memoryId) throw new Error("Legacy durable memory promotion returned no memory ID.");
      void refreshEmbedding(compatibilityCandidate, memoryId);
      return {
        ok: true,
        lifecycleStatus: "compatibility_bypassed",
        candidatePersisted: false,
        promotedMemoryId: memoryId,
      };
    } catch (fallbackError) {
      return {
        ok: false,
        lifecycleStatus: "compatibility_failed",
        candidatePersisted: false,
        reason: "compatibility_promotion_failed",
        error: normalizeError(fallbackError),
      };
    }
  }

  if (["approved", "compatibility_bypassed"].includes(staged.candidate.lifecycleStatus)) {
    return {
      ok: true,
      lifecycleStatus: staged.candidate.lifecycleStatus,
      candidateId: staged.candidate.candidateId,
      duplicate: true,
      promotedMemoryId: staged.candidate.promotedMemoryId,
      idempotent: true,
    };
  }

  if (requiresReview) {
    return {
      ok: true,
      lifecycleStatus: staged.candidate.lifecycleStatus,
      candidateId: staged.candidate.candidateId,
      duplicate: staged.duplicate,
      promotedMemoryId: null,
    };
  }

  const candidate = staged.candidate;
  try {
    const promotedMemoryId = db.transaction(() => {
      const memoryId = legacyPromote(candidate);
      if (!memoryId) throw new Error("Legacy durable memory promotion returned no memory ID.");
      if (typeof options.beforeLifecycleUpdate === "function") {
        options.beforeLifecycleUpdate({ candidate, promotedMemoryId: memoryId });
      }
      const changed = conditionalCompatibilityMemoryCandidate(
        candidate.candidateId,
        candidate.targetType,
        candidate.targetId,
        "compatibility_bypassed",
        memoryId,
      );
      if (!changed) throw new Error("Compatibility candidate lifecycle update affected zero rows.");
      return memoryId;
    })();

    void refreshEmbedding(candidate, promotedMemoryId);
    return {
      ok: true,
      lifecycleStatus: "compatibility_bypassed",
      candidateId: candidate.candidateId,
      duplicate: staged.duplicate,
      promotedMemoryId,
    };
  } catch (error) {
    try {
      const memoryId = legacyPromote(candidate);
      if (memoryId) {
        const changed = conditionalCompatibilityMemoryCandidate(
          candidate.candidateId,
          candidate.targetType,
          candidate.targetId,
          "compatibility_bypassed",
          memoryId,
        );
        if (!changed) {
          return {
            ok: false,
            lifecycleStatus: "compatibility_failed",
            candidateId: candidate.candidateId,
            reason: "compatibility_state_update_failed",
            promotedMemoryId: memoryId,
            error: normalizeError(error),
          };
        }
        void refreshEmbedding(candidate, memoryId);
        return {
          ok: true,
          lifecycleStatus: "compatibility_bypassed",
          candidateId: candidate.candidateId,
          duplicate: staged.duplicate,
          promotedMemoryId: memoryId,
          warning: "Candidate transaction fallback used legacy promotion.",
        };
      }
    } catch (fallbackError) {
      try {
        conditionalCompatibilityMemoryCandidate(
          candidate.candidateId,
          candidate.targetType,
          candidate.targetId,
          "compatibility_failed",
          null,
        );
      } catch {
        /* The last known lifecycle state is retained; failure is returned below. */
      }
      return {
        ok: false,
        lifecycleStatus: "compatibility_failed",
        candidateId: candidate.candidateId,
        reason: "compatibility_promotion_failed",
        error: normalizeError(fallbackError),
      };
    }

    return {
      ok: false,
      lifecycleStatus: "compatibility_failed",
      candidateId: candidate.candidateId,
      reason: "compatibility_promotion_failed",
      error: normalizeError(error),
    };
  }
}

export function approveMemoryCandidate({ req, candidateId } = {}) {
  return approveMemoryCandidateWithHooks({ req, candidateId });
}

export function approveMemoryCandidateWithHooks({ req, candidateId, beforeLifecycleUpdate = null, database = db } = {}) {
  const candidate = getMemoryCandidate(candidateId, database);
  if (!candidate) return { ok: false, statusCode: 404, error: "Memory candidate not found." };

  const authorization = authorizeCandidate(req, candidate);
  if (!authorization.ok) return authorization;

  if (candidate.lifecycleStatus === "approved") {
    if (!candidate.promotedMemoryId) {
      return { ok: false, statusCode: 409, error: "Approved candidate has no promoted memory ID." };
    }
    return { ok: true, lifecycleStatus: "approved", promotedMemoryId: candidate.promotedMemoryId, idempotent: true };
  }
  if (!["pending", "promotion_failed"].includes(candidate.lifecycleStatus)) {
    return {
      ok: false,
      statusCode: 409,
      lifecycleStatus: candidate.lifecycleStatus,
      error: `Invalid memory candidate lifecycle state: ${candidate.lifecycleStatus}`,
    };
  }

  try {
    database.exec("BEGIN IMMEDIATE");
    const reloaded = getMemoryCandidate(candidate.candidateId, database);
    if (!reloaded) throw new Error("Memory candidate disappeared during approval.");
    if (reloaded.lifecycleStatus === "approved") {
      if (!reloaded.promotedMemoryId) throw new Error("Approved candidate has no promoted memory ID.");
      database.exec("COMMIT");
      return {
        ok: true,
        lifecycleStatus: "approved",
        promotedMemoryId: reloaded.promotedMemoryId,
        idempotent: true,
      };
    }
    if (!["pending", "promotion_failed"].includes(reloaded.lifecycleStatus)) {
      database.exec("ROLLBACK");
      return {
        ok: false,
        statusCode: 409,
        lifecycleStatus: reloaded.lifecycleStatus,
        error: `Invalid memory candidate lifecycle state: ${reloaded.lifecycleStatus}`,
      };
    }

    const durableDuplicateId = findDurableDuplicate(reloaded, database);
    if (durableDuplicateId) {
      const changed = conditionalApproveMemoryCandidate(
        reloaded.candidateId,
        reloaded.targetType,
        reloaded.targetId,
        durableDuplicateId,
        database,
      );
      if (!changed) throw new Error("Candidate lifecycle update affected zero rows.");
      database.exec("COMMIT");
      return {
        ok: true,
        lifecycleStatus: "approved",
        promotedMemoryId: durableDuplicateId,
        idempotent: true,
        durableDuplicate: true,
      };
    }

    const promotedMemoryId = legacyPromote(reloaded, database);
    if (!promotedMemoryId) throw new Error("Durable memory promotion returned no memory ID.");
    if (typeof beforeLifecycleUpdate === "function") {
      beforeLifecycleUpdate({ candidate: reloaded, promotedMemoryId });
    }
    const changed = conditionalApproveMemoryCandidate(
      reloaded.candidateId,
      reloaded.targetType,
      reloaded.targetId,
      promotedMemoryId,
      database,
    );
    if (!changed) throw new Error("Candidate lifecycle update affected zero rows.");
    database.exec("COMMIT");
  } catch (error) {
    try { database.exec("ROLLBACK"); } catch {}

    let failureRecorded = false;
    try {
      failureRecorded = recordPromotionFailure(candidate.candidateId, candidate.targetType, candidate.targetId, error, database);
    } catch {}

    return {
      ok: false,
      lifecycleStatus: failureRecorded ? "promotion_failed" : candidate.lifecycleStatus,
      failureStateRecordingFailed: !failureRecorded,
      statusCode: 500,
      error: normalizeError(error),
    };
  }

  const promotedCandidate = getMemoryCandidate(candidate.candidateId, database);
  void refreshEmbedding(promotedCandidate, promotedCandidate?.promotedMemoryId, database);
  return {
    ok: true,
    lifecycleStatus: "approved",
    promotedMemoryId: promotedCandidate?.promotedMemoryId,
    idempotent: false,
  };
}

export function rejectMemoryCandidate({ req, candidateId, database = db } = {}) {
  const candidate = getMemoryCandidate(candidateId, database);
  if (!candidate) return { ok: false, statusCode: 404, error: "Memory candidate not found." };

  const authorization = authorizeCandidate(req, candidate);
  if (!authorization.ok) return authorization;
  if (!["pending", "promotion_failed"].includes(candidate.lifecycleStatus)) {
    return {
      ok: false,
      statusCode: 409,
      lifecycleStatus: candidate.lifecycleStatus,
      error: `Invalid memory candidate lifecycle state: ${candidate.lifecycleStatus}`,
    };
  }

  const changed = conditionalRejectMemoryCandidate(candidate.candidateId, candidate.targetType, candidate.targetId, database);
  if (!changed) {
    return { ok: false, statusCode: 409, error: "Memory candidate lifecycle transition was lost to a concurrent update." };
  }
  return { ok: true, lifecycleStatus: "rejected", promotedMemoryId: null };
}

export function getMemoryCandidateStatus(candidateId) {
  return getMemoryCandidate(candidateId);
}

export function listReviewableMemoryCandidates({ req, personalityId = null, limit = 50 } = {}) {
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

  const safeLimit = Number.isFinite(Number(limit)) ? Math.min(100, Math.max(1, Math.floor(Number(limit)))) : 50;
  const rows = db.prepare(`
    SELECT candidate.candidateId, candidate.targetType, candidate.targetId,
      candidate.content, candidate.memoryType, candidate.importance,
      candidate.sourceModality, candidate.sourceTurnId, candidate.extractorName,
      candidate.extractorVersion, candidate.confidence, candidate.provenanceClass,
      candidate.evidenceSummary, candidate.lifecycleStatus, candidate.retryCount,
      candidate.createdAt, candidate.sourceOccurredAt, candidate.scopeType,
      candidate.scopePersonalityId, candidate.scopeUserId,
      CASE WHEN candidate.targetType = 'personality' THEN persona.name ELSE user.displayName END AS targetName
    FROM memory_candidates AS candidate
    LEFT JOIN personalities AS persona
      ON candidate.targetType = 'personality' AND persona.id = candidate.targetId
    LEFT JOIN users AS user
      ON candidate.targetType = 'user' AND user.id = candidate.targetId
    WHERE candidate.lifecycleStatus IN ('pending', 'promotion_failed')
      AND candidate.scopeType <> 'legacy_unscoped'
      AND (candidate.scopeUserId IS NULL OR candidate.scopeUserId = ?)
      AND (candidate.scopePersonalityId IS NULL OR EXISTS (
        SELECT 1 FROM personalities AS scoped_persona
        WHERE scoped_persona.id = candidate.scopePersonalityId
          AND scoped_persona.ownerId = ?
      ))
      AND ((candidate.targetType = 'user' AND candidate.targetId = ?)
        OR (candidate.targetType = 'personality' AND persona.ownerId = ?))
      AND (? IS NULL OR (
        (candidate.targetType = 'personality' AND candidate.targetId = ?)
        OR (candidate.targetType = 'user' AND (
          (candidate.scopeType = 'user_global' AND candidate.scopePersonalityId IS NULL)
          OR (candidate.scopeType = 'persona_user' AND candidate.scopePersonalityId = ?)
        ))
      ))
    ORDER BY candidate.createdAt DESC, candidate.candidateId DESC
    LIMIT ?
  `).all(actor.localUserId, actor.localUserId, actor.localUserId, actor.localUserId, scopedPersonalityId, scopedPersonalityId, scopedPersonalityId, safeLimit);

  return { ok: true, candidates: rows };
}

export function findDurableMemoryDuplicate(candidateId) {
  const candidate = getMemoryCandidate(candidateId);
  if (!candidate) return null;
  return findDurableDuplicate(candidate);
}
