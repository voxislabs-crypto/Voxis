export function normalizeDecisionRow(row) {
  if (!row || typeof row !== "object") return row;
  const rejection = row.rejectionReason !== undefined && row.rejectionReason !== null
    ? row.rejectionReason
    : row.rejection_reason;
  return {
    ...row,
    decisionId: row.decisionId ?? row.decision_id ?? null,
    reviewId: row.reviewId ?? row.review_id ?? null,
    memoryId: row.memoryId ?? row.memory_id ?? null,
    personalityId: row.personalityId ?? row.personality_id ?? null,
    targetLayer: row.targetLayer ?? row.target_layer ?? null,
    rejectionReason: rejection === undefined ? null : rejection,
    createdAt: row.createdAt ?? row.created_at ?? null,
    action: row.action,
    applied: row.applied,
  };
}

export function summarizeRegulation(store, personalityId) {
  const memories = store.listMemories(personalityId);
  const decisions = store.listDecisions().map(normalizeDecisionRow).filter((row) => {
    if (personalityId == null) return true;
    if (row.personalityId != null && Number(row.personalityId) === Number(personalityId)) return true;
    return memories.some((memory) => String(memory.id) === String(row.memoryId));
  });
  const reviews = store.listReviews(personalityId);
  const influences = store.listInfluences(personalityId);
  const countLayer = (layer) => memories.filter((memory) => (memory.layer || "working") === layer).length;
  const countAction = (action, applied) => decisions.filter((row) => {
    if (row.action !== action) return false;
    if (applied == null) return true;
    return Number(row.applied) === applied;
  }).length;

  return {
    working: countLayer("working"),
    recent: countLayer("recent"),
    longTerm: countLayer("long_term"),
    promotions: countAction("promote", 1),
    holds: countAction("hold", 1),
    allowDecay: countAction("allow_decay", 1),
    rejections: decisions.filter((row) => row.rejectionReason).length,
    holdExhausted: decisions.filter((row) => row.rejectionReason === "hold_limit").length,
    reviewFailures: reviews.filter((row) => (row.status || row.status) === "failed").length,
    shadowReviews: reviews.filter((row) => Number(row.shadow ?? 1) === 1).length,
    influenceShadow: influences.filter((row) => row.status === "shadow").length,
    influenceActive: influences.filter((row) => row.status === "active").length,
    influenceExpired: influences.filter((row) => row.status === "expired").length,
  };
}
