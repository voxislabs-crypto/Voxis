import { randomUUID } from "node:crypto";
import { MEMORY_RUBRIC } from "./memoryRubric.js";
import { isSystemOnlyRecurrence } from "./memoryEvidence.js";

export const HOLD_MAX = 2;
export const HOLD_MIN_MS = 3 * 24 * 60 * 60 * 1000;
export const HOLD_MAX_MS = 7 * 24 * 60 * 60 * 1000;
export const RECENT_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
export const LONG_TERM_RETENTION_MS = 180 * 24 * 60 * 60 * 1000;

const NEXT_LAYER = {
  working: "recent",
  recent: "long_term",
};

function iso(ms) {
  return new Date(ms).toISOString();
}

function canonicalPersonalityId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

function priorSnapshot(memory) {
  return {
    personalityId: memory.personalityId ?? null,
    layer: memory.layer,
    expiresAt: memory.expiresAt || null,
    importance: memory.importance,
    content: memory.content,
    sourceType: memory.sourceType || "",
    sourceRef: memory.sourceRef || "",
    supersededBy: memory.supersededBy || null,
    review: memory.review,
  };
}

function reject(store, memory, decision, now, reason) {
  const row = {
    decisionId: randomUUID(),
    reviewId: decision.reviewId || null,
    memoryId: String(decision.memoryId),
    action: decision.action || "reject",
    targetLayer: decision.targetLayer || null,
    confidence: Number.isFinite(Number(decision.confidence)) ? Number(decision.confidence) : null,
    scores: decision.scores || null,
    reason: decision.reason || "",
    personalityId: memory?.personalityId ?? null,
    applied: 0,
    rejectionReason: reason,
    priorJson: memory ? priorSnapshot(memory) : null,
    createdAt: iso(now),
  };
  store.insertDecision(row);
  return { applied: false, rejectionReason: reason, decision: row, memory };
}

function isExpired(memory, now) {
  if (!memory?.expiresAt) return false;
  const expires = Date.parse(memory.expiresAt);
  if (!Number.isFinite(expires)) return false;
  if (memory.review?.status === "expired") return true;
  return expires <= now;
}

function isDeleted(memory) {
  if (!memory) return true;
  if (Number(memory.enabled) === 0) return true;
  return memory.review?.status === "deleted";
}

export function applyMemoryDecision(store, decision, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const authorizedPersonalityId = canonicalPersonalityId(options.personalityId);
  if (authorizedPersonalityId == null) {
    return reject(store, null, decision || {}, now, "pilot_not_configured");
  }
  const memory = store.getMemory(decision?.memoryId);
  if (!memory) {
    return reject(store, null, decision || {}, now, "unknown_memory");
  }
  if (canonicalPersonalityId(memory.personalityId) !== authorizedPersonalityId) {
    return reject(store, memory, decision, now, "personality_not_authorized");
  }
  if (isDeleted(memory)) {
    return reject(store, memory, decision, now, "deleted");
  }
  if (memory.metadata?.retentionProhibited) {
    return reject(store, memory, decision, now, "retention_prohibited");
  }

  const action = String(decision?.action || "");
  if (!["promote", "hold", "allow_decay"].includes(action)) {
    return reject(store, memory, decision, now, "invalid_action");
  }
  if (decision.action === "delete" || decision.targetLayer === "deleted") {
    return reject(store, memory, decision, now, "council_cannot_delete");
  }

  if (action === "promote" || action === "hold") {
    if (isExpired(memory, now)) {
      return reject(store, memory, decision, now, "expired");
    }
  }

  if (action === "promote" && isSystemOnlyRecurrence(memory)) {
    return reject(store, memory, decision, now, "system_generated_recurrence");
  }

  if (action === "promote") {
    return applyPromotion(store, memory, decision, now);
  }
  if (action === "hold") {
    return applyHold(store, memory, decision, now);
  }
  return applyDecay(store, memory, decision, now);
}

function applyPromotion(store, memory, decision, now) {
  const target = String(decision.targetLayer || "");
  const expected = NEXT_LAYER[memory.layer];
  if (!expected || target !== expected) {
    return reject(store, memory, decision, now, "invalid_transition");
  }
  if (target === "long_term" && memory.metadata?.sensitive) {
    return reject(store, memory, decision, now, "sensitive_long_term");
  }
  if (!MEMORY_RUBRIC.rules.councilMayPromoteSensitiveMemoryAutomatically && target === "long_term" && memory.metadata?.sensitive) {
    return reject(store, memory, decision, now, "sensitive_long_term");
  }

  const retention = target === "long_term" ? LONG_TERM_RETENTION_MS : RECENT_RETENTION_MS;
  const review = {
    ...memory.review,
    status: "promoted",
    lastReviewedAt: iso(now),
    reviewCount: Number(memory.review?.reviewCount || 0) + 1,
    holdCount: 0,
  };
  const saved = store.saveMemory(memory.id, {
    layer: target,
    expiresAt: iso(now + retention),
    review,
    updatedAt: iso(now),
  });
  if (saved.content !== memory.content || saved.importance !== memory.importance) {
    store.saveMemory(memory.id, {
      content: memory.content,
      importance: memory.importance,
      sourceType: memory.sourceType,
      sourceRef: memory.sourceRef,
    });
  }
  const row = record(store, memory, decision, now, { applied: 1, targetLayer: target });
  return { applied: true, rejectionReason: null, decision: row, memory: store.getMemory(memory.id) };
}

function applyHold(store, memory, decision, now) {
  const holdCount = Number(memory.review?.holdCount || 0);
  if (holdCount >= HOLD_MAX) {
    return reject(store, memory, decision, now, "hold_limit");
  }
  const reviewAfter = Date.parse(decision.reviewAfter || "");
  if (!Number.isFinite(reviewAfter)) {
    return reject(store, memory, decision, now, "hold_requires_review_after");
  }
  const span = reviewAfter - now;
  if (span < HOLD_MIN_MS || span > HOLD_MAX_MS) {
    return reject(store, memory, decision, now, "hold_duration");
  }
  const existing = Date.parse(memory.expiresAt || "");
  const capped = now + HOLD_MAX_MS;
  const extended = Math.min(reviewAfter, capped);
  const expiresAt = Number.isFinite(existing) && existing > extended
    ? memory.expiresAt
    : iso(extended);
  const review = {
    ...memory.review,
    status: "hold",
    lastReviewedAt: iso(now),
    reviewCount: Number(memory.review?.reviewCount || 0) + 1,
    holdCount: holdCount + 1,
    reviewAfter: iso(reviewAfter),
  };
  store.saveMemory(memory.id, {
    expiresAt,
    review,
    updatedAt: iso(now),
  });
  const row = record(store, memory, decision, now, { applied: 1, targetLayer: null });
  return { applied: true, rejectionReason: null, decision: row, memory: store.getMemory(memory.id) };
}

function applyDecay(store, memory, decision, now) {
  const review = {
    ...memory.review,
    status: "allow_decay",
    lastReviewedAt: iso(now),
    reviewCount: Number(memory.review?.reviewCount || 0) + 1,
  };
  store.saveMemory(memory.id, {
    expiresAt: memory.expiresAt || null,
    review,
    updatedAt: iso(now),
  });
  const row = record(store, memory, decision, now, { applied: 1, targetLayer: null });
  return { applied: true, rejectionReason: null, decision: row, memory: store.getMemory(memory.id) };
}

function record(store, memory, decision, now, { applied, targetLayer }) {
  const row = {
    decisionId: randomUUID(),
    reviewId: decision.reviewId || null,
    memoryId: String(memory.id),
    action: decision.action,
    targetLayer,
    confidence: Number(decision.confidence),
    scores: decision.scores || null,
    personalityId: memory.personalityId ?? null,
    reason: decision.reason || "",
    applied,
    rejectionReason: null,
    priorJson: priorSnapshot(memory),
    createdAt: iso(now),
  };
  store.insertDecision(row);
  return row;
}

export function sweepExpirations(store, now = Date.now()) {
  const expired = [];
  for (const memory of store.listMemories()) {
    if (!memory.expiresAt || memory.review?.status === "expired" || memory.review?.status === "deleted") {
      continue;
    }
    if (Date.parse(memory.expiresAt) > now) continue;
    store.saveMemory(memory.id, {
      review: { ...memory.review, status: "expired" },
      updatedAt: iso(now),
    });
    expired.push(store.getMemory(memory.id));
  }
  return expired;
}

export function supersedeMemory(store, oldId, newId, now = Date.now()) {
  const older = store.getMemory(oldId);
  const newer = store.getMemory(newId);
  if (!older || !newer) {
    return { applied: false, rejectionReason: "unknown_memory" };
  }
  store.saveMemory(older.id, {
    supersededBy: String(newer.id),
    review: { ...older.review, status: "superseded", lastReviewedAt: iso(now) },
    updatedAt: iso(now),
  });
  return { applied: true, memory: store.getMemory(older.id) };
}

export function listCurrentMemories(store, personalityId) {
  return store.listMemories(personalityId).filter((memory) => {
    if (Number(memory.enabled) === 0) return false;
    if (memory.supersededBy) return false;
    const status = memory.review?.status;
    if (status === "expired" || status === "deleted" || status === "superseded") return false;
    return true;
  });
}
