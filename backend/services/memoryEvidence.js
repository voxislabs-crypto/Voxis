const INDEPENDENT_ORIGINS = new Set([
  "user_explicit",
  "user_inferred",
  "conversation_observed",
  "external_verified",
]);

const NON_EVIDENCE_ORIGINS = new Set([
  "system_generated",
  "council_generated",
  "retrieval",
]);

export function emptyEvidence() {
  return {
    recurrenceCount: 0,
    explicitCorrections: 0,
    explicitFeedback: 0,
    utilityEvents: 0,
    retrievalCount: 0,
    provenanceCounts: {},
  };
}

export function emptyReview() {
  return {
    status: "pending",
    lastReviewedAt: null,
    reviewCount: 0,
    holdCount: 0,
  };
}

function bump(counts, key) {
  const next = { ...counts };
  next[key] = Number(next[key] || 0) + 1;
  return next;
}

// Retrieval, silence, and system-authored text do not become recurrence.
export function applyEvidenceEvent(evidence, event) {
  const current = {
    ...emptyEvidence(),
    ...(evidence || {}),
    provenanceCounts: { ...(evidence?.provenanceCounts || {}) },
  };
  if (!event || event.kind === "silence" || event.silent) {
    return current;
  }

  const origin = String(event.origin || "").trim();
  if (event.kind === "retrieval" || origin === "retrieval") {
    return {
      ...current,
      retrievalCount: Number(current.retrievalCount || 0) + 1,
      provenanceCounts: bump(current.provenanceCounts, "retrieval"),
    };
  }

  if (NON_EVIDENCE_ORIGINS.has(origin)) {
    return {
      ...current,
      provenanceCounts: bump(current.provenanceCounts, origin),
    };
  }

  if (!INDEPENDENT_ORIGINS.has(origin)) {
    return current;
  }

  const next = {
    ...current,
    provenanceCounts: bump(current.provenanceCounts, origin),
  };
  if (event.kind === "occurrence") {
    next.recurrenceCount = Number(next.recurrenceCount || 0) + 1;
  }
  if (event.kind === "correction" && origin === "user_explicit") {
    next.explicitCorrections = Number(next.explicitCorrections || 0) + 1;
  }
  if (event.kind === "feedback" && origin === "user_explicit") {
    next.explicitFeedback = Number(next.explicitFeedback || 0) + 1;
  }
  if (event.kind === "utility" && origin !== "user_inferred") {
    next.utilityEvents = Number(next.utilityEvents || 0) + 1;
  }
  return next;
}

export function independentEvidenceCount(evidence) {
  const counts = evidence?.provenanceCounts || {};
  return [...INDEPENDENT_ORIGINS].reduce((total, key) => total + Number(counts[key] || 0), 0);
}

export function isSystemOnlyRecurrence(memory) {
  const evidence = memory?.evidence || {};
  const counts = evidence.provenanceCounts || {};
  const systemish = Number(counts.system_generated || 0)
    + Number(counts.council_generated || 0)
    + Number(counts.retrieval || 0);
  const recurrence = Number(evidence.recurrenceCount || 0);
  if (evidence.recurrenceSource === "retrieval") return true;
  if (evidence.retrievalOnly) return true;
  if (systemish > 0 && independentEvidenceCount(evidence) === 0 && recurrence > 0) return true;
  if (recurrence > 0 && independentEvidenceCount(evidence) === 0 && systemish > 0) return true;
  return false;
}

export function classifyFeedback(event) {
  if (!event || event.silent || event.kind === "silence") return null;
  const text = event.text == null ? null : String(event.text);
  if (text == null || text.trim() === "") return null;
  const origin = event.origin === "user_explicit" ? "user_explicit" : "inferred";
  return {
    type: "feedback",
    origin,
    classification: origin === "user_explicit"
      ? String(event.classification || "positive")
      : `possibly_${String(event.classification || "positive")}`,
    confidence: origin === "user_explicit" ? 0.9 : 0.42,
    timestamp: event.timestamp || null,
    sourceRef: event.sourceRef || null,
  };
}
