import db from "../db/db.js";
import { getAuthenticatedActor } from "../gatekeeper/authorization.js";
import { getPersonalityById } from "../models/personalityModel.js";

function positiveId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function scopeMatches(candidate, scope) {
  return candidate.scopeType === scope.scopeType
    && (candidate.scopePersonalityId ?? null) === scope.scopePersonalityId
    && (candidate.scopeUserId ?? null) === scope.scopeUserId;
}

/**
 * Manually reassign one durable legacy memory row. The matching candidate
 * ledger rows (if any) follow the durable row in the same transaction.
 * Unpromoted candidate rows remain quarantined.
 */
export function reassignLegacyMemoryScope({
  req,
  recordType,
  recordId,
  scopeType,
  personalityId = null,
} = {}) {
  const actor = getAuthenticatedActor(req);
  if (!actor) return { ok: false, statusCode: 401, error: "Authentication required." };

  const id = positiveId(recordId);
  if (!id) return { ok: false, statusCode: 400, error: "A valid memory record id is required." };
  if (!["personality_memory", "user_memory"].includes(recordType)) {
    return { ok: false, statusCode: 400, error: "Only durable memory records can be reassigned." };
  }

  const normalizedScopeType = String(scopeType || "").trim();
  let requestedPersonalityId = null;
  if (recordType === "personality_memory") {
    if (normalizedScopeType !== "persona_user") {
      return { ok: false, statusCode: 400, error: "Persona memories can only be assigned to this owner's persona scope." };
    }
  } else if (normalizedScopeType === "user_global") {
    if (personalityId != null && personalityId !== "") {
      return { ok: false, statusCode: 400, error: "User-global memory cannot include a personality id." };
    }
  } else if (normalizedScopeType === "persona_user") {
    requestedPersonalityId = positiveId(personalityId);
    if (!requestedPersonalityId) {
      return { ok: false, statusCode: 400, error: "Choose an owned personality for persona-specific user memory." };
    }
    if (!getPersonalityById(requestedPersonalityId, actor.localUserId)) {
      return { ok: false, statusCode: 404, error: "Personality not found." };
    }
  } else {
    return { ok: false, statusCode: 400, error: "Unsupported memory scope." };
  }

  const nextScope = {
    scopeType: normalizedScopeType,
    scopeUserId: actor.localUserId,
    scopePersonalityId: recordType === "personality_memory"
      ? null
      : requestedPersonalityId,
  };

  try {
    return db.transaction(() => {
      if (recordType === "user_memory" && normalizedScopeType === "persona_user"
        && !getPersonalityById(requestedPersonalityId, actor.localUserId)) {
        return { ok: false, statusCode: 404, error: "Personality not found." };
      }

      let row;
      let linkedCandidates;

      if (recordType === "personality_memory") {
        row = db.prepare(`
          SELECT memory.id, memory.personalityId, memory.scopeType, memory.scopeUserId
          FROM personality_memory AS memory
          INNER JOIN personalities AS persona ON persona.id = memory.personalityId
          WHERE memory.id = ? AND persona.ownerId = ?
        `).get(id, actor.localUserId);
        if (!row) return { ok: false, statusCode: 404, error: "Memory record not found." };
        if (row.scopeType !== "legacy_unscoped") {
          return { ok: false, statusCode: 409, error: "This memory record is no longer in legacy quarantine." };
        }
        nextScope.scopePersonalityId = Number(row.personalityId);
        linkedCandidates = db.prepare(`
          SELECT candidateId, scopeType, scopePersonalityId, scopeUserId
          FROM memory_candidates
          WHERE targetType = 'personality'
            AND targetId = ?
            AND promotedMemoryId = ?
        `).all(row.personalityId, id);
      } else {
        row = db.prepare(`
          SELECT id, userId, scopeType, scopePersonalityId
          FROM user_memory
          WHERE id = ? AND userId = ?
        `).get(id, actor.localUserId);
        if (!row) return { ok: false, statusCode: 404, error: "Memory record not found." };
        if (row.scopeType !== "legacy_unscoped") {
          return { ok: false, statusCode: 409, error: "This memory record is no longer in legacy quarantine." };
        }
        linkedCandidates = db.prepare(`
          SELECT candidateId, scopeType, scopePersonalityId, scopeUserId
          FROM memory_candidates
          WHERE targetType = 'user'
            AND targetId = ?
            AND promotedMemoryId = ?
        `).all(actor.localUserId, id);
      }

      const conflictingCandidate = linkedCandidates.find((candidate) => (
        candidate.scopeType !== "legacy_unscoped" && !scopeMatches(candidate, nextScope)
      ));
      if (conflictingCandidate) {
        return {
          ok: false,
          statusCode: 409,
          error: "A linked candidate already has a different scope. No records were changed.",
        };
      }

      let updated;
      if (recordType === "personality_memory") {
        updated = db.prepare(`
          UPDATE personality_memory
          SET scopeType = 'persona_user', scopeUserId = ?, updatedAt = CURRENT_TIMESTAMP
          WHERE id = ? AND scopeType = 'legacy_unscoped'
        `).run(actor.localUserId, id).changes;
      } else {
        updated = db.prepare(`
          UPDATE user_memory
          SET scopeType = ?, scopePersonalityId = ?, updatedAt = CURRENT_TIMESTAMP
          WHERE id = ? AND userId = ? AND scopeType = 'legacy_unscoped'
        `).run(normalizedScopeType, requestedPersonalityId, id, actor.localUserId).changes;
      }

      if (updated !== 1) {
        return { ok: false, statusCode: 409, error: "The memory record changed before reassignment. Refresh and review it again." };
      }

      const updateCandidate = db.prepare(`
        UPDATE memory_candidates
        SET scopeType = ?, scopePersonalityId = ?, scopeUserId = ?
        WHERE candidateId = ? AND scopeType = 'legacy_unscoped'
      `);
      let candidateRowsUpdated = 0;
      for (const candidate of linkedCandidates) {
        if (candidate.scopeType === "legacy_unscoped") {
          candidateRowsUpdated += updateCandidate.run(
            nextScope.scopeType,
            nextScope.scopePersonalityId,
            nextScope.scopeUserId,
            candidate.candidateId,
          ).changes;
        }
      }

      const audit = db.prepare(`
        INSERT INTO memory_scope_reassignment_audits (
          actorUserId, recordType, recordId, previousScopeType, nextScopeType,
          scopeUserId, scopePersonalityId, linkedCandidateCount
        ) VALUES (?, ?, ?, 'legacy_unscoped', ?, ?, ?, ?)
      `).run(
        actor.localUserId,
        recordType,
        id,
        nextScope.scopeType,
        nextScope.scopeUserId,
        nextScope.scopePersonalityId,
        candidateRowsUpdated,
      );

      return {
        ok: true,
        recordType,
        recordId: id,
        scopeType: nextScope.scopeType,
        scopeUserId: nextScope.scopeUserId,
        scopePersonalityId: nextScope.scopePersonalityId,
        linkedCandidateRowsUpdated: candidateRowsUpdated,
        auditId: Number(audit.lastInsertRowid),
      };
    })();
  } catch (error) {
    return {
      ok: false,
      statusCode: 500,
      error: "Memory scope reassignment failed; no partial changes were committed.",
    };
  }
}
