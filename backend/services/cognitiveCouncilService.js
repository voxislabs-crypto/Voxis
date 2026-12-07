import { createHash, randomUUID } from "node:crypto";
import { COGNITIVE_COUNCIL_PROMPT } from "./dualRegulatorPrompts.js";
import { influenceApplyAuthorizedFor } from "./dualRegulatorFlags.js";
import { extractJsonObject } from "./memoryCouncilService.js";

export const COGNITIVE_INTERVAL_MS = 3 * 60 * 60 * 1000;
export const DEFAULT_INFLUENCE_MS = 7 * 24 * 60 * 60 * 1000;
export const MODERATE_WEIGHT_CAP = 0.6;

const DIRECTIONS = new Set(["lean_more", "ease_off", "hold"]);
const FORBIDDEN_KEYS = ["goals", "newGoals", "personality", "retentionPolicy", "memoryPolicy"];

function digest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

export function cognitiveReviewDue({ lastReviewAt, now, signals }) {
  const at = lastReviewAt ? Date.parse(lastReviewAt) : null;
  if (Number.isFinite(at) && now - at < COGNITIVE_INTERVAL_MS) return false;
  if (!signals) return false;
  return Boolean(
    signals.delivery
    || signals.feedback
    || signals.memoryEvent
    || signals.moodChange
    || signals.openLoopChange
    || signals.repeatedPattern
    || signals.influenceNearingExpiry,
  );
}

export function deriveCognitiveSignals({ memories = [], influences = [], sinceMs = 0, now = Date.now() }) {
  const recent = memories.filter((memory) => {
    const created = Date.parse(memory.createdAt || "");
    return Number.isFinite(created) && created >= sinceMs;
  });
  const deliveries = recent.filter((memory) => memory.memoryType === "reach_out_delivery");
  const reflections = recent.filter((memory) => memory.memoryType === "reflection" || memory.memoryType === "private_thought");
  const counts = new Map();
  for (const memory of reflections) {
    if (memory.metadata?.influenceAdjusted) continue;
    const key = String(memory.content || "").trim().toLowerCase();
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const day = 24 * 60 * 60 * 1000;
  return {
    delivery: deliveries.length > 0,
    feedback: deliveries.some((memory) => memory.metadata?.feedbackOrigin === "user_explicit"),
    repeatedPattern: [...counts.values()].some((count) => count >= 2),
    influenceNearingExpiry: influences.some((note) => {
      if (note.status !== "active") return false;
      const expires = Date.parse(note.expiresAt || "");
      return Number.isFinite(expires) && expires - now <= day && expires > now;
    }),
    memoryEvent: false,
    moodChange: false,
    openLoopChange: false,
  };
}

function isTimeout(error) {
  const message = String(error?.message || error || "").toLowerCase();
  return error?.name === "TimeoutError"
    || error?.name === "AbortError"
    || message.includes("timeout")
    || message.includes("timed out");
}

export function parseCognitiveCouncilOutput(text, { allowedSubjects, now, previousAdjustments = [] }) {
  let parsed;
  try {
    parsed = extractJsonObject(text);
  } catch {
    return { ok: false, error: "invalid_json" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "invalid_json" };
  }
  if (FORBIDDEN_KEYS.some((key) => Object.prototype.hasOwnProperty.call(parsed, key))) {
    return { ok: false, error: "forbidden_authority" };
  }
  const adjustments = Array.isArray(parsed.adjustments) ? parsed.adjustments : [];
  const accepted = [];
  const rejected = [];
  const previousDirection = new Map(
    previousAdjustments
      .filter((item) => item?.subject && item?.direction)
      .map((item) => [item.subject, item.direction]),
  );
  for (const adjustment of adjustments) {
    const subject = String(adjustment?.subject || "").trim();
    if (!allowedSubjects.has(subject)) {
      rejected.push({ ...adjustment, subject, rejectionReason: "unknown_subject" });
      continue;
    }
    if (!DIRECTIONS.has(adjustment.direction)) {
      rejected.push({ ...adjustment, subject, rejectionReason: "invalid_direction" });
      continue;
    }
    if (adjustment.direction === "hold") continue;
    const weight = Number(adjustment.weight);
    if (!Number.isFinite(weight) || weight < 0.1 || weight > 1) {
      rejected.push({ ...adjustment, subject, rejectionReason: "invalid_weight" });
      continue;
    }
    const evidenceCount = Number(adjustment.evidenceCount || 0);
    if (evidenceCount < 2 && weight >= 0.5) {
      rejected.push({ ...adjustment, subject, rejectionReason: "single_event" });
      continue;
    }
    const previous = previousDirection.get(subject);
    if (previous && previous !== adjustment.direction && evidenceCount < 3) {
      rejected.push({ ...adjustment, subject, rejectionReason: "reversal" });
      continue;
    }
    const expiresAt = Date.parse(adjustment.expiresAt || "");
    if (!Number.isFinite(expiresAt) || expiresAt <= now) {
      rejected.push({ ...adjustment, subject, rejectionReason: "missing_expiry" });
      continue;
    }
    const cappedExpiry = Math.min(expiresAt, now + DEFAULT_INFLUENCE_MS);
    accepted.push({
      subject,
      direction: adjustment.direction,
      weight,
      effectiveWeight: Math.min(weight, MODERATE_WEIGHT_CAP),
      confidence: Number(adjustment.confidence || 0),
      evidenceCount,
      reason: String(adjustment.reason || "").slice(0, 400),
      expiresAt: new Date(cappedExpiry).toISOString(),
    });
  }
  return {
    ok: true,
    noChange: accepted.length === 0,
    adjustments: accepted,
    rejected,
  };
}

export async function runCognitiveReview({
  store,
  personalityId = null,
  bundle,
  allowedSubjects,
  now = Date.now(),
  llm,
  apply = false,
  signals = { delivery: true },
  lastReviewAt = null,
  previousAdjustments = [],
}) {
  const reviewId = randomUUID();
  const createdAt = new Date(now).toISOString();
  if (!cognitiveReviewDue({ lastReviewAt, now, signals })) {
    return { ok: true, skipped: true, calledModel: false, reviewId, adjustments: [] };
  }

  const subjects = allowedSubjects instanceof Set
    ? allowedSubjects
    : new Set(allowedSubjects || []);
  let text = "";
  try {
    text = await llm({
      system: COGNITIVE_COUNCIL_PROMPT,
      user: JSON.stringify({ ...bundle, reviewId, allowedSubjects: [...subjects] }),
    });
  } catch (error) {
    const failure = isTimeout(error) ? "timeout" : "llm_failed";
    store.insertCognitiveReview({
      reviewId,
      personalityId,
      createdAt,
      inputDigest: digest(bundle || {}),
      status: "failed",
      outputJson: null,
      error: failure,
    });
    return { ok: false, skipped: false, calledModel: true, reviewId, error: failure, adjustments: [] };
  }

  const parsed = parseCognitiveCouncilOutput(text, {
    allowedSubjects: subjects,
    now,
    previousAdjustments,
  });
  if (!parsed.ok) {
    store.insertCognitiveReview({
      reviewId,
      personalityId,
      createdAt,
      inputDigest: digest(bundle || {}),
      status: "failed",
      outputJson: String(text || "").slice(0, 4000),
      error: parsed.error,
    });
    return { ok: false, skipped: false, calledModel: true, reviewId, error: parsed.error, adjustments: [] };
  }

  if (parsed.adjustments.length === 0) {
    store.insertCognitiveReview({
      reviewId,
      personalityId,
      createdAt,
      inputDigest: digest(bundle || {}),
      status: "completed",
      outputJson: JSON.stringify({ noChange: true, rejected: parsed.rejected }),
      error: null,
    });
    return { ok: true, skipped: false, calledModel: true, reviewId, adjustments: [], rejected: parsed.rejected };
  }

  const expiresAt = parsed.adjustments.reduce((latest, item) => (
    item.expiresAt > latest ? item.expiresAt : latest
  ), parsed.adjustments[0].expiresAt);
  const activate = apply === true && influenceApplyAuthorizedFor(personalityId).apply;
  const influence = {
    influenceId: randomUUID(),
    reviewId,
    personalityId,
    createdAt,
    expiresAt,
    adjustments: parsed.adjustments,
    status: activate ? "active" : "shadow",
    appliedAt: activate ? createdAt : null,
  };
  store.insertInfluence(influence);
  store.insertCognitiveReview({
    reviewId,
    personalityId,
    createdAt,
    inputDigest: digest(bundle || {}),
    status: "completed",
    outputJson: JSON.stringify({ adjustments: parsed.adjustments, rejected: parsed.rejected }),
    error: null,
  });
  return {
    ok: true,
    skipped: false,
    calledModel: true,
    reviewId,
    adjustments: parsed.adjustments,
    influence,
    rejected: parsed.rejected,
  };
}
