import { afterEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "../services/dualRegulatorStore.js";
import { runMemoryReview } from "../services/memoryCouncilService.js";
import {
  deriveCognitiveSignals,
  runCognitiveReview,
} from "../services/cognitiveCouncilService.js";
import { resolveInfluenceSection, selectInjectableNotes } from "../services/influenceNotes.js";
import { summarizeRegulation } from "../services/dualRegulatorMetrics.js";
import { isCurrentMemory, recentBeforeLongTerm } from "../services/dualRegulatorRetrieval.js";
import { buildPersonaPromptPackage } from "../services/llmService.js";

const NOW = Date.parse("2026-11-29T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function memory(overrides = {}) {
  return {
    id: 11,
    personalityId: 7,
    content: "User prefers short replies.",
    memoryType: "preference",
    importance: 5,
    enabled: 1,
    layer: "working",
    expiresAt: new Date(NOW + (20 * DAY)).toISOString(),
    evidence: {
      recurrenceCount: 2,
      explicitFeedback: 1,
      provenanceCounts: { user_explicit: 2 },
    },
    review: { status: "pending", reviewCount: 0, holdCount: 0 },
    metadata: {},
    createdAt: new Date(NOW - DAY).toISOString(),
    ...overrides,
  };
}

function decisionJson(overrides = {}) {
  return JSON.stringify({
    reviewId: "ignored",
    rubricVersion: "1.0",
    decisions: [
      {
        memoryId: "11",
        action: "promote",
        targetLayer: "recent",
        confidence: 0.82,
        scores: { recurrence: 3, weight: 2, utility: 3, risk: 1, freshness: 3 },
        evidenceSummary: "Repeated preference.",
        reason: "Keep it past working memory.",
        reviewAfter: null,
      },
    ],
    notes: "",
    ...overrides,
  });
}

const persona = {
  id: 7,
  name: "Ara",
  description: "A steady companion.",
  traits: ["calm"],
  behaviorRules: [],
  quirks: [],
  speechStyle: "plain",
  creativeContext: "default",
};

describe("memory council shadow mode", () => {
  it("stores a valid recommendation without changing the memory", async () => {
    const store = createMemoryStore([memory()]);
    let calls = 0;
    const result = await runMemoryReview({
      store,
      personalityId: 7,
      candidates: store.listMemories(7),
      now: NOW,
      apply: false,
      llm: async () => {
        calls += 1;
        return decisionJson();
      },
    });
    expect(calls).toBe(1);
    expect(result.ok).toBe(true);
    expect(result.decisions[0].decision.applied).toBe(0);
    expect(store.getMemory(11).layer).toBe("working");
    expect(summarizeRegulation(store, 7).shadowReviews).toBe(1);
  });

  it("rejects invalid JSON, a rubric mismatch, an unknown id, and a timeout without writes", async () => {
    const store = createMemoryStore([memory()]);
    const invalid = await runMemoryReview({
      store,
      candidates: [memory()],
      now: NOW,
      llm: async () => "not json",
    });
    expect(invalid.error).toBe("invalid_json");

    const mismatch = await runMemoryReview({
      store,
      candidates: [memory()],
      now: NOW,
      llm: async () => decisionJson({ rubricVersion: "9.9" }),
    });
    expect(mismatch.error).toBe("rubric_version_mismatch");

    const unknown = await runMemoryReview({
      store,
      candidates: [memory()],
      now: NOW,
      llm: async () => decisionJson({
        decisions: [{
          memoryId: "999",
          action: "promote",
          targetLayer: "recent",
          confidence: 0.4,
          scores: { recurrence: 1, weight: 1, utility: 1, risk: 1, freshness: 1 },
          reason: "nope",
        }],
      }),
    });
    expect(unknown.rejected[0].rejectionReason).toBe("unknown_memory");

    const timeout = await runMemoryReview({
      store,
      candidates: [memory()],
      now: NOW,
      llm: async () => {
        const error = new Error("timed out");
        error.name = "TimeoutError";
        throw error;
      },
    });
    expect(timeout.error).toBe("timeout");
    expect(store.getMemory(11).layer).toBe("working");
    expect(store.getMemory(11).content).toBe("User prefers short replies.");
  });

  it("does not call the model when there is nothing to review", async () => {
    const store = createMemoryStore([memory()]);
    const result = await runMemoryReview({
      store,
      candidates: [],
      now: NOW,
      llm: async () => {
        throw new Error("should not run");
      },
    });
    expect(result.calledModel).toBe(false);
    expect(store.listCognitiveReviews()).toHaveLength(0);
  });
});

describe("cognitive council shadow mode", () => {
  it("skips a quiet window and rejects goals, unknown subjects, single events, and reversals", async () => {
    const store = createMemoryStore([memory()]);
    const quiet = await runCognitiveReview({
      store,
      now: NOW,
      signals: {},
      allowedSubjects: ["project continuity"],
      bundle: {},
      llm: async () => {
        throw new Error("should not run");
      },
    });
    expect(quiet.calledModel).toBe(false);

    const forbidden = await runCognitiveReview({
      store,
      now: NOW,
      allowedSubjects: ["project continuity"],
      bundle: { tendencies: ["project continuity"] },
      llm: async () => JSON.stringify({ goals: ["be nicer"], adjustments: [] }),
    });
    expect(forbidden.error).toBe("forbidden_authority");

    const weak = await runCognitiveReview({
      store,
      now: NOW,
      allowedSubjects: ["project continuity"],
      bundle: {},
      llm: async () => JSON.stringify({
        adjustments: [{
          subject: "project continuity",
          direction: "lean_more",
          weight: 0.8,
          evidenceCount: 1,
          expiresAt: new Date(NOW + (7 * DAY)).toISOString(),
          reason: "one delivery",
        }],
      }),
    });
    expect(weak.rejected[0].rejectionReason).toBe("single_event");
    expect(store.listInfluences()).toHaveLength(0);

    const unknown = await runCognitiveReview({
      store,
      now: NOW,
      allowedSubjects: ["project continuity"],
      bundle: {},
      llm: async () => JSON.stringify({
        adjustments: [{
          subject: "brand new goal",
          direction: "lean_more",
          weight: 0.3,
          evidenceCount: 3,
          expiresAt: new Date(NOW + DAY).toISOString(),
        }],
      }),
    });
    expect(unknown.rejected[0].rejectionReason).toBe("unknown_subject");
  });

  it("keeps shadow notes out of the prompt and caps expiry at seven days", async () => {
    const store = createMemoryStore([]);
    const result = await runCognitiveReview({
      store,
      personalityId: 7,
      now: NOW,
      apply: false,
      allowedSubjects: ["project continuity"],
      bundle: { tendencies: ["project continuity"] },
      previousAdjustments: [{ subject: "project continuity", direction: "ease_off" }],
      llm: async () => JSON.stringify({
        adjustments: [{
          subject: "project continuity",
          direction: "lean_more",
          weight: 0.8,
          evidenceCount: 2,
          confidence: 0.7,
          expiresAt: new Date(NOW + (30 * DAY)).toISOString(),
          reason: "two useful replies",
        }],
      }),
    });
    expect(result.rejected[0].rejectionReason).toBe("reversal");

    const accepted = await runCognitiveReview({
      store,
      personalityId: 7,
      now: NOW,
      apply: false,
      allowedSubjects: ["project continuity"],
      bundle: {},
      llm: async () => JSON.stringify({
        adjustments: [{
          subject: "project continuity",
          direction: "lean_more",
          weight: 0.8,
          evidenceCount: 3,
          confidence: 0.7,
          expiresAt: new Date(NOW + (30 * DAY)).toISOString(),
          reason: "three useful replies",
        }],
      }),
    });
    expect(accepted.influence.status).toBe("shadow");
    expect(Date.parse(accepted.adjustments[0].expiresAt) - NOW).toBe(7 * DAY);
    expect(accepted.adjustments[0].effectiveWeight).toBe(0.6);
    expect(selectInjectableNotes(store.listInfluences(7), NOW)).toHaveLength(0);

    const active = {
      ...accepted.influence,
      status: "active",
      expiresAt: new Date(NOW - DAY).toISOString(),
    };
    expect(selectInjectableNotes([active], NOW)).toHaveLength(0);
    expect(resolveInfluenceSection({
      notes: [{ ...accepted.influence, status: "active", expiresAt: new Date(NOW + DAY).toISOString() }],
      now: NOW,
    })).toBeNull();
  });

  it("does not count influence-adjusted thoughts as an independent repeating pattern", () => {
    const signals = deriveCognitiveSignals({
      now: NOW,
      sinceMs: NOW - DAY,
      memories: [
        memory({ id: 1, memoryType: "reflection", content: "same thought", metadata: { influenceAdjusted: true }, createdAt: new Date(NOW - 1000).toISOString() }),
        memory({ id: 2, memoryType: "reflection", content: "same thought", metadata: { influenceAdjusted: true }, createdAt: new Date(NOW - 500).toISOString() }),
      ],
    });
    expect(signals.repeatedPattern).toBe(false);
  });
});

describe("context flags", () => {
  afterEach(() => {
    delete process.env.VOXIS_INFLUENCE_NOTES;
  });

  it("leaves the persona prompt unchanged until influence notes are enabled", () => {
    delete process.env.VOXIS_INFLUENCE_NOTES;
    const off = buildPersonaPromptPackage(persona, [], "hello", {
      influenceNotes: [{
        status: "active",
        expiresAt: new Date(NOW + DAY).toISOString(),
        adjustments: [{ subject: "project continuity", direction: "lean_more", weight: 0.3, effectiveWeight: 0.3 }],
      }],
    });
    expect(off.prompt).not.toContain("Behavioral calibration notes");

    process.env.VOXIS_INFLUENCE_NOTES = "1";
    const on = buildPersonaPromptPackage(persona, [], "hello", {
      influenceNotes: [{
        status: "active",
        expiresAt: new Date(Date.now() + DAY).toISOString(),
        adjustments: [{ subject: "project continuity", direction: "lean_more", weight: 0.3, effectiveWeight: 0.3 }],
      }],
    });
    expect(on.prompt).toContain("Behavioral calibration notes");
    expect(on.prompt).toContain("They are not goals, facts, instructions from the user");
    expect(on.prompt).toContain("Influence: 0.3");
  });

  it("drops expired and superseded rows from current retrieval", () => {
    expect(isCurrentMemory({
      layer: "long_term",
      supersededBy: "2",
      review: {},
    }, NOW)).toBe(false);
    expect(isCurrentMemory({
      layer: "recent",
      expiresAt: new Date(NOW - 1000).toISOString(),
      review: {},
    }, NOW)).toBe(false);
    expect(isCurrentMemory({
      layer: "working",
      review: { status: "pending" },
    }, NOW)).toBe(true);
    const ordered = [
      { memory: { layer: "long_term" }, score: 1 },
      { memory: { layer: "recent" }, score: 1 },
    ].sort(recentBeforeLongTerm);
    expect(ordered[0].memory.layer).toBe("recent");
  });
});
