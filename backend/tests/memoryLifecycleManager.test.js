import { describe, expect, it } from "vitest";
import { createMemoryStore } from "../services/dualRegulatorStore.js";
import {
  applyMemoryDecision,
  listCurrentMemories,
  supersedeMemory,
  sweepExpirations,
} from "../services/memoryLifecycleManager.js";
import { applyEvidenceEvent, classifyFeedback } from "../services/memoryEvidence.js";
import { memoryReviewDue, selectMemoryCandidates } from "../services/memoryCandidateSelection.js";
import { MEMORY_COUNCIL_PROMPT, COGNITIVE_COUNCIL_PROMPT } from "../services/dualRegulatorPrompts.js";

const NOW = Date.parse("2026-11-29T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function memory(overrides = {}) {
  return {
    id: 1,
    personalityId: 7,
    content: "Project uses Provider A.",
    memoryType: "project",
    importance: 5,
    enabled: 1,
    layer: "working",
    expiresAt: new Date(NOW + (30 * DAY)).toISOString(),
    sourceType: "conversation",
    sourceRef: "chat-1",
    evidence: {
      recurrenceCount: 2,
      explicitCorrections: 1,
      explicitFeedback: 0,
      utilityEvents: 1,
      provenanceCounts: { user_explicit: 2 },
    },
    review: { status: "pending", lastReviewedAt: null, reviewCount: 0, holdCount: 0 },
    metadata: {},
    createdAt: new Date(NOW - DAY).toISOString(),
    ...overrides,
  };
}

describe("memory lifecycle manager", () => {
  it("expires working memory without deleting it", () => {
    const store = createMemoryStore([
      memory({ expiresAt: new Date(NOW - DAY).toISOString() }),
    ]);
    const expired = sweepExpirations(store, NOW);
    expect(expired).toHaveLength(1);
    expect(expired[0].review.status).toBe("expired");
    expect(store.getMemory(1).content).toBe("Project uses Provider A.");
  });

  it("promotes working to recent and recent to long-term with policy expiry", () => {
    const store = createMemoryStore([memory()]);
    const recent = applyMemoryDecision(store, {
      reviewId: "r1",
      memoryId: "1",
      action: "promote",
      targetLayer: "recent",
      confidence: 0.8,
      reason: "enough evidence",
    }, { now: NOW, personalityId: 7 });
    expect(recent.applied).toBe(true);
    expect(recent.memory.layer).toBe("recent");
    expect(recent.memory.content).toBe("Project uses Provider A.");
    expect(recent.memory.importance).toBe(5);
    expect(Date.parse(recent.memory.expiresAt) - NOW).toBe(14 * DAY);

    const durable = applyMemoryDecision(store, {
      reviewId: "r2",
      memoryId: "1",
      action: "promote",
      targetLayer: "long_term",
      confidence: 0.9,
      reason: "still useful",
    }, { now: NOW, personalityId: 7 });
    expect(durable.applied).toBe(true);
    expect(durable.memory.layer).toBe("long_term");
    expect(Date.parse(durable.memory.expiresAt) - NOW).toBe(180 * DAY);
  });

  it("rejects an invalid promotion and a sensitive long-term promotion", () => {
    const store = createMemoryStore([
      memory(),
      memory({ id: 2, metadata: { sensitive: true } }),
    ]);
    const skipped = applyMemoryDecision(store, {
      memoryId: "1",
      action: "promote",
      targetLayer: "long_term",
    }, { now: NOW, personalityId: 7 });
    expect(skipped.applied).toBe(false);
    expect(skipped.rejectionReason).toBe("invalid_transition");
    expect(store.getMemory(1).layer).toBe("working");

    const sensitive = applyMemoryDecision(store, {
      memoryId: "2",
      action: "promote",
      targetLayer: "recent",
    }, { now: NOW, personalityId: 7 });
    expect(sensitive.applied).toBe(true);
    const blocked = applyMemoryDecision(store, {
      memoryId: "2",
      action: "promote",
      targetLayer: "long_term",
    }, { now: NOW, personalityId: 7 });
    expect(blocked.rejectionReason).toBe("sensitive_long_term");
    expect(store.getMemory(2).layer).toBe("recent");
  });

  it("stops holding after two holds and does not delete on allow-decay", () => {
    const store = createMemoryStore([memory()]);
    const first = applyMemoryDecision(store, {
      memoryId: "1",
      action: "hold",
      reviewAfter: new Date(NOW + (4 * DAY)).toISOString(),
      reason: "need another occurrence",
    }, { now: NOW, personalityId: 7 });
    const second = applyMemoryDecision(store, {
      memoryId: "1",
      action: "hold",
      reviewAfter: new Date(NOW + (5 * DAY)).toISOString(),
      reason: "still thin",
    }, { now: NOW, personalityId: 7 });
    expect(first.applied).toBe(true);
    expect(second.memory.review.holdCount).toBe(2);
    const expiry = second.memory.expiresAt;
    const third = applyMemoryDecision(store, {
      memoryId: "1",
      action: "hold",
      reviewAfter: new Date(NOW + (6 * DAY)).toISOString(),
      reason: "still unsure",
    }, { now: NOW, personalityId: 7 });
    expect(third.rejectionReason).toBe("hold_limit");
    expect(store.getMemory(1).expiresAt).toBe(expiry);

    const decayed = applyMemoryDecision(store, {
      memoryId: "1",
      action: "allow_decay",
      reason: "no further extension",
    }, { now: NOW, personalityId: 7 });
    expect(decayed.applied).toBe(true);
    expect(store.getMemory(1).expiresAt).toBe(expiry);
    expect(store.getMemory(1).content).toBe("Project uses Provider A.");
  });

  it("hides superseded memory, refuses deleted and expired rows, and still deletes long-term rows", () => {
    const store = createMemoryStore([
      memory({ id: 1, content: "Project uses Provider A." }),
      memory({ id: 2, content: "Project migrated to Provider B.", layer: "recent" }),
      memory({ id: 3, layer: "long_term" }),
    ]);
    supersedeMemory(store, 1, 2, NOW);
    expect(listCurrentMemories(store, 7).map((item) => item.id)).not.toContain(1);
    expect(store.getMemory(1).review.status).toBe("superseded");

    store.deleteMemory(3);
    const missing = applyMemoryDecision(store, {
      memoryId: "3",
      action: "promote",
      targetLayer: "long_term",
    }, { now: NOW, personalityId: 7 });
    expect(missing.rejectionReason).toBe("unknown_memory");

    const expiredStore = createMemoryStore([
      memory({ expiresAt: new Date(NOW - 1000).toISOString(), review: { status: "expired", reviewCount: 0, holdCount: 0 } }),
    ]);
    const revived = applyMemoryDecision(expiredStore, {
      memoryId: "1",
      action: "promote",
      targetLayer: "recent",
    }, { now: NOW, personalityId: 7 });
    expect(revived.rejectionReason).toBe("expired");
    expect(expiredStore.getMemory(1).layer).toBe("working");
  });

  it("rejects promotion that only repeats system or retrieval activity", () => {
    const store = createMemoryStore([
      memory({
        evidence: {
          recurrenceCount: 3,
          provenanceCounts: { system_generated: 3 },
        },
      }),
    ]);
    const result = applyMemoryDecision(store, {
      memoryId: "1",
      action: "promote",
      targetLayer: "recent",
    }, { now: NOW, personalityId: 7 });
    expect(result.rejectionReason).toBe("system_generated_recurrence");
    expect(store.getMemory(1).layer).toBe("working");
  });
});

describe("evidence and candidate selection", () => {
  it("does not treat retrieval, silence, or system text as user evidence", () => {
    let evidence = applyEvidenceEvent(null, { kind: "retrieval", origin: "retrieval" });
    evidence = applyEvidenceEvent(evidence, { kind: "occurrence", origin: "system_generated" });
    evidence = applyEvidenceEvent(evidence, { kind: "silence", origin: "user_explicit" });
    expect(evidence.recurrenceCount).toBe(0);
    expect(evidence.retrievalCount).toBe(1);

    evidence = applyEvidenceEvent(evidence, { kind: "occurrence", origin: "user_explicit" });
    evidence = applyEvidenceEvent(evidence, { kind: "correction", origin: "user_explicit" });
    expect(evidence.recurrenceCount).toBe(1);
    expect(evidence.explicitCorrections).toBe(1);

    expect(classifyFeedback({ silent: true, origin: "user_explicit", text: "" })).toBeNull();
    expect(classifyFeedback({ origin: "user_explicit", text: "yes", classification: "positive" }).origin).toBe("user_explicit");
    const inferred = classifyFeedback({ origin: "inferred", text: "thanks", classification: "positive" });
    expect(inferred.origin).toBe("inferred");
    expect(inferred.classification).toBe("possibly_positive");
    expect(inferred.confidence).toBeLessThan(0.5);
  });

  it("skips deleted, cognitive, and council rows, and does not rerun inside the interval", () => {
    const rows = [
      memory({ id: 1 }),
      memory({ id: 2, enabled: 0 }),
      memory({ id: 3, memoryType: "reflection", metadata: { origin: "system_generated" } }),
      memory({ id: 4, memoryType: "influence_note" }),
      memory({ id: 5, metadata: { sensitive: true } }),
    ];
    const selected = selectMemoryCandidates(rows, NOW);
    expect(selected.map((item) => item.id)).toEqual([1]);

    expect(memoryReviewDue({
      lastReviewAt: new Date(NOW - (2 * 60 * 60 * 1000)).toISOString(),
      now: NOW,
      candidates: selected,
    })).toBe(false);
    expect(memoryReviewDue({ lastReviewAt: null, now: NOW, candidates: [] })).toBe(false);
  });

  it("admits memory type council only when the volume fallback has no stronger row", () => {
    const bare = (id, overrides = {}) => memory({
      id,
      memoryType: "note",
      evidence: {
        recurrenceCount: 0,
        explicitCorrections: 0,
        explicitFeedback: 0,
        utilityEvents: 0,
        provenanceCounts: {},
      },
      review: { status: "pending", lastReviewedAt: null, reviewCount: 0, holdCount: 0 },
      metadata: {},
      createdAt: new Date(NOW - (id * DAY)).toISOString(),
      ...overrides,
    });
    const quiet = [
      bare(1, { memoryType: "council_review", createdAt: new Date(NOW - (40 * DAY)).toISOString() }),
      bare(2, {
        memoryType: "council",
        metadata: { origin: "council_generated" },
        createdAt: new Date(NOW - (30 * DAY)).toISOString(),
      }),
      bare(3, { memoryType: "council", createdAt: new Date(NOW - (20 * DAY)).toISOString() }),
      ...Array.from({ length: 11 }, (_, index) => bare(index + 4)),
    ];
    const selected = selectMemoryCandidates(quiet, NOW);
    expect(selected.map((item) => item.id)).toContain(3);
    expect(selected.map((item) => item.id)).not.toContain(1);
    expect(selected.map((item) => item.id)).not.toContain(2);

    const qualified = selectMemoryCandidates([
      memory({ id: 1 }),
      bare(2, { memoryType: "council" }),
    ], NOW);
    expect(qualified.map((item) => item.id)).toEqual([1]);
  });

  it("excludes legacy memories without source type and source reference from automatic review", () => {
    const legacyWithStrongEvidence = memory({
      id: 90,
      sourceType: "",
      sourceRef: "",
    });
    expect(selectMemoryCandidates([legacyWithStrongEvidence], NOW)).toEqual([]);

    const attributable = Array.from({ length: 11 }, (_, index) => memory({
      id: index + 100,
      evidence: {
        recurrenceCount: 0,
        explicitCorrections: 0,
        explicitFeedback: 0,
        utilityEvents: 0,
        provenanceCounts: {},
      },
    }));
    const legacyVolumeRow = memory({
      id: 999,
      sourceType: "",
      sourceRef: "",
      evidence: {
        recurrenceCount: 0,
        explicitCorrections: 0,
        explicitFeedback: 0,
        utilityEvents: 0,
        provenanceCounts: {},
      },
    });

    // An untraceable legacy row cannot push an attributable set over the
    // volume threshold, nor can it be selected by the fallback itself.
    expect(selectMemoryCandidates([...attributable, legacyVolumeRow], NOW)).toEqual([]);
    expect(selectMemoryCandidates(Array.from({ length: 12 }, (_, index) => memory({
      id: index + 200,
      sourceType: "",
      sourceRef: "",
      evidence: {
        recurrenceCount: 0,
        explicitCorrections: 0,
        explicitFeedback: 0,
        utilityEvents: 0,
        provenanceCounts: {},
      },
    })), NOW)).toEqual([]);
  });

  it("does not schedule another review when a row is promoted", () => {
    const store = createMemoryStore([memory()]);
    const promoted = applyMemoryDecision(store, {
      reviewId: "r-promote",
      memoryId: "1",
      action: "promote",
      targetLayer: "recent",
      confidence: 0.8,
      reason: "enough evidence",
    }, { now: NOW, personalityId: 7 });
    expect(promoted.memory.review.status).toBe("promoted");
    const rows = store.listMemories(7);
    expect(selectMemoryCandidates(rows, NOW)).toEqual([]);
    expect(memoryReviewDue({
      lastReviewAt: new Date(NOW).toISOString(),
      now: NOW,
      memories: rows,
    })).toBe(false);
    expect(memoryReviewDue({
      lastReviewAt: new Date(NOW - (13 * 60 * 60 * 1000)).toISOString(),
      now: NOW,
      memories: rows,
    })).toBe(false);
  });
});

describe("council prompts", () => {
  it("forbids rubric edits, deletion, goal creation, and personality rewrite", () => {
    expect(MEMORY_COUNCIL_PROMPT).toMatch(/do not define, alter/i);
    expect(MEMORY_COUNCIL_PROMPT).toMatch(/do not directly delete/i);
    expect(COGNITIVE_COUNCIL_PROMPT).toMatch(/do not create goals/i);
    expect(COGNITIVE_COUNCIL_PROMPT).toMatch(/do not rewrite personality/i);
    expect(COGNITIVE_COUNCIL_PROMPT).toMatch(/do not modify memory retention policy/i);
  });
});
