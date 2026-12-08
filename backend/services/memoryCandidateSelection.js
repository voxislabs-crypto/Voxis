import { independentEvidenceCount } from "./memoryEvidence.js";

export const WORKING_VOLUME_THRESHOLD = 12;
export const MAX_CANDIDATES = 8;
export const RECENT_EXPIRY_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;

const COGNITIVE_TYPES = new Set([
  "reflection",
  "private_thought",
  "open_loop",
  "reach_out_candidate",
  "reach_out_delivery",
  "council_review",
  "influence_note",
]);

function hasIdentifiableProvenance(memory) {
  return Boolean(
    String(memory?.sourceType || "").trim()
    && String(memory?.sourceRef || "").trim()
  );
}

function excluded(memory) {
  if (!memory) return true;
  if (Number(memory.enabled) === 0) return true;
  if (memory.review?.status === "deleted" || memory.review?.status === "expired") return true;
  if (memory.metadata?.retentionProhibited) return true;
  if (memory.metadata?.sensitive) return true;
  if (memory.metadata?.rawTranscript) return true;
  if (COGNITIVE_TYPES.has(memory.memoryType)) return true;
  const origin = memory.metadata?.origin;
  if (origin === "system_generated" || origin === "council_generated") return true;
  if (String(memory.content || "").length > 4000) return true;
  // Legacy rows without a traceable source remain readable, but are never
  // automatically submitted to a memory council for review.
  if (!hasIdentifiableProvenance(memory)) return true;
  return false;
}

function sufficient(memory) {
  const evidence = memory.evidence || {};
  if (independentEvidenceCount(evidence) <= 0 && Number(evidence.recurrenceCount || 0) > 0) {
    return false;
  }
  return Number(evidence.recurrenceCount || 0) >= 2
    || Number(evidence.explicitCorrections || 0) > 0
    || Number(evidence.explicitFeedback || 0) > 0
    || Number(evidence.utilityEvents || 0) > 0
    || memory.review?.status === "hold"
    || memory.review?.status === "pending_review"
    || memory.metadata?.contradiction
    || memory.metadata?.contextChanged;
}

export function selectMemoryCandidates(memories, now = Date.now()) {
  const rows = Array.isArray(memories) ? memories : [];
  const eligible = rows.filter((memory) => !excluded(memory));
  const chosen = [];
  const seen = new Set();

  function take(memory) {
    const id = String(memory.id);
    if (seen.has(id) || chosen.length >= MAX_CANDIDATES) return;
    seen.add(id);
    chosen.push(memory);
  }

  for (const memory of eligible) {
    if (memory.layer === "working" && sufficient(memory)) take(memory);
  }
  for (const memory of eligible) {
    if (memory.layer !== "recent" || !memory.expiresAt) continue;
    const remaining = Date.parse(memory.expiresAt) - now;
    if (remaining >= 0 && remaining <= RECENT_EXPIRY_WINDOW_MS) take(memory);
  }
  for (const memory of eligible) {
    if (memory.metadata?.contradiction || memory.review?.status === "pending_review") take(memory);
  }

  const workingCount = eligible.filter((memory) => memory.layer === "working" || !memory.layer).length;
  if (chosen.length === 0 && workingCount >= WORKING_VOLUME_THRESHOLD) {
    const oldest = [...eligible]
      .filter((memory) => (memory.layer || "working") === "working")
      .sort((left, right) => Date.parse(left.createdAt || 0) - Date.parse(right.createdAt || 0));
    for (const memory of oldest) take(memory);
  }

  return chosen;
}

export function memoryReviewDue({ lastReviewAt, now, candidates, memories }) {
  const at = lastReviewAt ? Date.parse(lastReviewAt) : null;
  if (Number.isFinite(at) && now - at < 12 * 60 * 60 * 1000) return false;
  const selected = candidates || selectMemoryCandidates(memories || [], now);
  return selected.length > 0;
}
