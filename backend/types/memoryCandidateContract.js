import { randomUUID } from "node:crypto";

export const MEMORY_CANDIDATE_STATUSES = Object.freeze([
  "pending",
  "promotion_failed",
  "approved",
  "rejected",
  "compatibility_bypassed",
  "compatibility_failed",
]);

export const MEMORY_CANDIDATE_TARGET_TYPES = Object.freeze(["personality", "user"]);
export const MEMORY_CANDIDATE_MODALITIES = Object.freeze(["text", "voice", "vision"]);
export const MEMORY_CANDIDATE_PROVENANCE = Object.freeze(["explicit", "inferred", "unknown"]);
export const MEMORY_SCOPE_TYPES = Object.freeze(["persona_user", "user_global", "legacy_unscoped"]);

function freezeClone(value) {
  return Object.freeze(structuredClone(value));
}

export function normalizeCandidateContent(content) {
  return String(content || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function createMemoryCandidate({
  candidateId = randomUUID(),
  targetType,
  targetId,
  content,
  memoryType = "note",
  importance = 5,
  sourceModality,
  sourceTurnId = null,
  scopeType = "legacy_unscoped",
  scopePersonalityId = null,
  scopeUserId = null,
  sourceOccurredAt = null,
  extractorName,
  extractorVersion = "1",
  confidence = null,
  provenanceClass = "inferred",
  evidenceSummary = "",
  affectSnapshot = null,
  lifecycleStatus = "pending",
  promotedMemoryId = null,
  retryCount = 0,
  lastError = null,
  createdAt,
} = {}) {
  if (typeof candidateId !== "string" || !candidateId.trim()) {
    throw new TypeError("Memory candidate requires a candidateId.");
  }
  if (!MEMORY_CANDIDATE_TARGET_TYPES.includes(targetType)) {
    throw new TypeError("Memory candidate requires a personality or user target type.");
  }
  if (!Number.isInteger(targetId) || targetId <= 0) {
    throw new TypeError("Memory candidate requires a positive targetId.");
  }
  const normalizedContent = String(content || "").replace(/\s+/g, " ").trim();
  if (!normalizedContent) {
    throw new TypeError("Memory candidate requires content.");
  }
  if (!MEMORY_CANDIDATE_MODALITIES.includes(sourceModality)) {
    throw new TypeError("Memory candidate requires text or voice source modality.");
  }
  if (sourceTurnId !== null && (typeof sourceTurnId !== "string" || !sourceTurnId.trim())) {
    throw new TypeError("Memory candidate sourceTurnId must be a turn ID or null.");
  }
  if (!MEMORY_SCOPE_TYPES.includes(scopeType)) {
    throw new TypeError("Memory candidate requires a supported scope type.");
  }
  const scopedPersonalityId = scopePersonalityId == null ? null : Number(scopePersonalityId);
  const scopedUserId = scopeUserId == null ? null : Number(scopeUserId);
  if (scopeType === "persona_user") {
    if (!Number.isInteger(scopedPersonalityId) || scopedPersonalityId <= 0
      || !Number.isInteger(scopedUserId) || scopedUserId <= 0) {
      throw new TypeError("Persona-user memory candidates require both scope identity ids.");
    }
    if (targetType === "personality" && scopedPersonalityId !== targetId) {
      throw new TypeError("Personality memory candidate scope must match its target personality.");
    }
    if (targetType === "user" && scopedUserId !== targetId) {
      throw new TypeError("User memory candidate scope must match its target user.");
    }
  } else if (scopeType === "user_global") {
    if (targetType !== "user" || scopedPersonalityId !== null || scopedUserId !== targetId) {
      throw new TypeError("User-global memory candidates require only their target user as scope.");
    }
  } else if (scopedPersonalityId !== null || scopedUserId !== null) {
    throw new TypeError("Legacy-unscoped candidates cannot carry partial scope identity.");
  }
  let normalizedSourceOccurredAt = null;
  if (sourceOccurredAt !== null) {
    const sourceTime = Date.parse(sourceOccurredAt);
    if (!Number.isFinite(sourceTime)) {
      throw new TypeError("Memory candidate sourceOccurredAt must be a valid timestamp or null.");
    }
    normalizedSourceOccurredAt = new Date(sourceTime).toISOString();
  }
  if (typeof extractorName !== "string" || !extractorName.trim()) {
    throw new TypeError("Memory candidate requires an extractorName.");
  }
  if (confidence !== null) {
    const numericConfidence = Number(confidence);
    if (!Number.isFinite(numericConfidence) || numericConfidence < 0 || numericConfidence > 1) {
      throw new TypeError("Memory candidate confidence must be null or between 0 and 1.");
    }
  }
  if (!MEMORY_CANDIDATE_PROVENANCE.includes(provenanceClass)) {
    throw new TypeError("Memory candidate requires explicit, inferred, or unknown provenance.");
  }
  if (!MEMORY_CANDIDATE_STATUSES.includes(lifecycleStatus)) {
    throw new TypeError(`Unknown memory candidate lifecycle status: ${lifecycleStatus}`);
  }

  const numericImportance = Number(importance);
  if (!Number.isInteger(numericImportance) || numericImportance < 1 || numericImportance > 10) {
    throw new TypeError("Memory candidate importance must be an integer from 1 to 10.");
  }

  if (affectSnapshot != null && (
    !affectSnapshot || typeof affectSnapshot !== "object" || Array.isArray(affectSnapshot)
    || !["valence", "arousal", "dominance"].every((key) => typeof affectSnapshot[key] === "number"
      && Number.isFinite(affectSnapshot[key]) && affectSnapshot[key] >= -1 && affectSnapshot[key] <= 1)
  )) {
    throw new TypeError("Memory candidate affectSnapshot requires valid VAD coordinates.");
  }
  return freezeClone({
    candidateId,
    targetType,
    targetId,
    content: normalizedContent,
    normalizedContent: normalizeCandidateContent(normalizedContent),
    memoryType: String(memoryType || "note").trim().toLowerCase().slice(0, 80) || "note",
    importance: numericImportance,
    sourceModality,
    sourceTurnId: sourceTurnId ?? null,
    scopeType,
    scopePersonalityId: scopedPersonalityId,
    scopeUserId: scopedUserId,
    sourceOccurredAt: normalizedSourceOccurredAt,
    extractorName,
    extractorVersion: String(extractorVersion || "1").trim().slice(0, 40) || "1",
    confidence: confidence === null ? null : Number(confidence),
    provenanceClass,
    evidenceSummary: String(evidenceSummary || "").trim().slice(0, 1000),
    affectSnapshot: affectSnapshot ? { ...affectSnapshot } : null,
    lifecycleStatus,
    promotedMemoryId: Number.isInteger(promotedMemoryId) && promotedMemoryId > 0 ? promotedMemoryId : null,
    retryCount: Number.isInteger(retryCount) && retryCount >= 0 ? retryCount : 0,
    lastError: typeof lastError === "string" ? lastError.slice(0, 1000) : null,
    createdAt: createdAt || new Date().toISOString(),
  });
}
