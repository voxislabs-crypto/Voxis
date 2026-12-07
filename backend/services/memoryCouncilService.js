import { createHash, randomUUID } from "node:crypto";
import { MEMORY_COUNCIL_PROMPT } from "./dualRegulatorPrompts.js";
import { MEMORY_RUBRIC, RUBRIC_DIMENSIONS } from "./memoryRubric.js";
import { memoryApplyAuthorizedFor } from "./dualRegulatorFlags.js";
import { applyMemoryDecision } from "./memoryLifecycleManager.js";

const ACTIONS = new Set(["promote", "hold", "allow_decay"]);

export function extractJsonObject(text) {
  const raw = String(text || "").trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1].trim() : raw;
  return JSON.parse(body);
}

function digest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

function scoreValue(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number <= 3;
}

export function parseMemoryCouncilOutput(text, { allowedIds, rubricVersion }) {
  let parsed;
  try {
    parsed = extractJsonObject(text);
  } catch {
    return { ok: false, error: "invalid_json" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "invalid_json" };
  }
  if (parsed.rules || parsed.rubric || parsed.retentionPolicy) {
    return { ok: false, error: "rubric_mutation" };
  }
  if (String(parsed.rubricVersion || "") !== rubricVersion) {
    return { ok: false, error: "rubric_version_mismatch" };
  }
  const decisions = Array.isArray(parsed.decisions) ? parsed.decisions : [];
  const accepted = [];
  const rejected = [];
  for (const decision of decisions) {
    const memoryId = String(decision?.memoryId || "");
    if (!allowedIds.has(memoryId)) {
      rejected.push({ ...decision, memoryId, rejectionReason: "unknown_memory" });
      continue;
    }
    if (!ACTIONS.has(decision.action)) {
      rejected.push({ ...decision, memoryId, rejectionReason: "invalid_action" });
      continue;
    }
    if (decision.action === "promote" && !decision.targetLayer) {
      rejected.push({ ...decision, memoryId, rejectionReason: "missing_target_layer" });
      continue;
    }
    const confidence = Number(decision.confidence);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      rejected.push({ ...decision, memoryId, rejectionReason: "invalid_confidence" });
      continue;
    }
    const scores = decision.scores || {};
    if (!RUBRIC_DIMENSIONS.every((dimension) => scoreValue(scores[dimension]))) {
      rejected.push({ ...decision, memoryId, rejectionReason: "invalid_scores" });
      continue;
    }
    if (decision.action === "hold" && !decision.reviewAfter) {
      rejected.push({ ...decision, memoryId, rejectionReason: "hold_requires_review_after" });
      continue;
    }
    accepted.push({
      memoryId,
      action: decision.action,
      targetLayer: decision.targetLayer || null,
      confidence,
      scores,
      evidenceSummary: String(decision.evidenceSummary || "").slice(0, 400),
      reason: String(decision.reason || "").slice(0, 400),
      reviewAfter: decision.reviewAfter || null,
    });
  }
  return { ok: true, notes: parsed.notes || "", decisions: accepted, rejected };
}

function decisionOwner(store, memoryId) {
  const memory = typeof store.getMemory === "function" ? store.getMemory(memoryId) : null;
  const id = Number(memory?.personalityId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function isTimeout(error) {
  const message = String(error?.message || error || "").toLowerCase();
  return error?.name === "TimeoutError"
    || error?.name === "AbortError"
    || message.includes("timeout")
    || message.includes("timed out");
}

export function buildMemoryReviewBundle({ reviewId, candidates, now, windowMs = 24 * 60 * 60 * 1000 }) {
  return {
    reviewId,
    reviewWindow: {
      start: new Date(now - windowMs).toISOString(),
      end: new Date(now).toISOString(),
    },
    rubricVersion: MEMORY_RUBRIC.rubricVersion,
    candidates: candidates.map((memory) => ({
      memoryId: String(memory.id),
      content: String(memory.content || "").slice(0, 500),
      layer: memory.layer || "working",
      createdAt: memory.createdAt,
      expiresAt: memory.expiresAt,
      evidence: {
        recurrenceCount: Number(memory.evidence?.recurrenceCount || 0),
        explicitCorrections: Number(memory.evidence?.explicitCorrections || 0),
        explicitFeedback: Number(memory.evidence?.explicitFeedback || 0),
        utilityEvents: Number(memory.evidence?.utilityEvents || 0),
      },
      context: {
        independentSources: Number(memory.metadata?.independentSources || 0),
        contradictions: memory.metadata?.contradiction ? 1 : 0,
        superseded: Boolean(memory.supersededBy),
      },
    })),
  };
}

export async function runMemoryReview({
  store,
  personalityId = null,
  candidates,
  now = Date.now(),
  llm,
  apply = false,
}) {
  const reviewId = randomUUID();
  const createdAt = new Date(now).toISOString();
  const gate = memoryApplyAuthorizedFor(personalityId);
  const effectiveApply = apply === true && gate.apply;
  if (!candidates?.length) {
    return { ok: true, skipped: true, calledModel: false, reviewId, decisions: [] };
  }

  const bundle = buildMemoryReviewBundle({ reviewId, candidates, now });
  let text = "";
  try {
    text = await llm({ system: MEMORY_COUNCIL_PROMPT, user: JSON.stringify(bundle) });
  } catch (error) {
    const failure = isTimeout(error) ? "timeout" : "llm_failed";
    store.insertReview({
      reviewId,
      personalityId,
      createdAt,
      rubricVersion: MEMORY_RUBRIC.rubricVersion,
      candidateCount: candidates.length,
      status: "failed",
      inputDigest: digest(bundle),
      outputJson: null,
      error: failure,
      shadow: effectiveApply ? 0 : 1,
    });
    return { ok: false, skipped: false, calledModel: true, reviewId, error: failure, decisions: [] };
  }

  const parsed = parseMemoryCouncilOutput(text, {
    allowedIds: new Set(candidates.map((memory) => String(memory.id))),
    rubricVersion: MEMORY_RUBRIC.rubricVersion,
  });
  if (!parsed.ok) {
    store.insertReview({
      reviewId,
      personalityId,
      createdAt,
      rubricVersion: MEMORY_RUBRIC.rubricVersion,
      candidateCount: candidates.length,
      status: "failed",
      inputDigest: digest(bundle),
      outputJson: String(text || "").slice(0, 4000),
      error: parsed.error,
      shadow: 1,
    });
    return { ok: false, skipped: false, calledModel: true, reviewId, error: parsed.error, decisions: [] };
  }

  const results = [];
  for (const decision of parsed.decisions) {
    if (!effectiveApply) {
      const shadow = {
        decisionId: randomUUID(),
        reviewId,
        memoryId: decision.memoryId,
        personalityId: decisionOwner(store, decision.memoryId),
        action: decision.action,
        targetLayer: decision.targetLayer,
        confidence: decision.confidence,
        scores: decision.scores,
        reason: decision.reason,
        applied: 0,
        rejectionReason: null,
        priorJson: null,
        createdAt,
      };
      store.insertDecision(shadow);
      results.push({ applied: false, shadow: true, decision: shadow });
      continue;
    }
    results.push(applyMemoryDecision(store, { ...decision, reviewId }, {
      now,
      personalityId: gate.pilotId,
    }));
  }
  for (const rejected of parsed.rejected) {
    store.insertDecision({
      decisionId: randomUUID(),
      reviewId,
      memoryId: rejected.memoryId,
      personalityId: decisionOwner(store, rejected.memoryId),
      action: rejected.action || "reject",
      targetLayer: rejected.targetLayer || null,
      confidence: Number.isFinite(Number(rejected.confidence)) ? Number(rejected.confidence) : null,
      scores: rejected.scores || null,
      reason: rejected.reason || "",
      applied: 0,
      rejectionReason: rejected.rejectionReason,
      priorJson: null,
      createdAt,
    });
  }

  store.insertReview({
    reviewId,
    personalityId,
    createdAt,
    rubricVersion: MEMORY_RUBRIC.rubricVersion,
    candidateCount: candidates.length,
    status: "completed",
    inputDigest: digest(bundle),
    outputJson: JSON.stringify({ notes: parsed.notes, decisions: parsed.decisions, rejected: parsed.rejected }),
    error: null,
    shadow: effectiveApply ? 0 : 1,
  });

  return {
    ok: true,
    skipped: false,
    calledModel: true,
    reviewId,
    decisions: results,
    rejected: parsed.rejected,
  };
}
