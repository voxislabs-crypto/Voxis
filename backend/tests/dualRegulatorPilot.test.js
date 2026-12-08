import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../models/memoryModel.js", () => ({
  getRelevantPersonalityMemory: vi.fn(async () => []),
  upsertMemoryFactWithEmbedding: vi.fn(async () => ({ id: 90 })),
  pruneMemory: vi.fn(),
  getPersonalityMemoryByType: vi.fn(() => []),
  updateMemoryFact: vi.fn(async () => null),
}));

vi.mock("../services/llmService.js", () => ({
  extractMemoryFacts: vi.fn(async () => ([
    { content: "User prefers short replies.", memoryType: "preference", importance: 4 },
  ])),
  generateChatCompletion: vi.fn(async () => "{}"),
  isLlmConfigured: vi.fn(() => true),
}));

vi.mock("../services/memoryCandidateService.js", () => ({
  stageMemoryCandidate: vi.fn(() => ({
    ok: true,
    lifecycleStatus: "compatibility_bypassed",
    promotedMemoryId: 90,
  })),
}));

vi.mock("../models/chatModel.js", () => ({
  getChatHistoryScopes: vi.fn(() => [1]),
  getRecentChatMessagesForUser: vi.fn(() => ([
    { role: "user", content: "I am stuck at work", createdAt: new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString() },
    { role: "assistant", content: "Want to unpack it?", createdAt: new Date(Date.now() - 29 * 60 * 60 * 1000).toISOString() },
  ])),
}));

vi.mock("../models/personalityModel.js", () => ({
  getAllPersonalities: vi.fn(() => []),
  updatePersonality: vi.fn(),
  updateMoodState: vi.fn(),
}));

vi.mock("../models/moodModel.js", () => ({
  getUserMood: vi.fn(() => null),
  upsertUserMood: vi.fn(),
}));

vi.mock("../models/settingsModel.js", () => ({
  getCognitionLoopConfig: vi.fn(() => ({
    enabled: true,
    intervalMinutes: 15,
    maxPersonalitiesPerRun: 8,
    recentMessagesWindow: 8,
    memoryContextLimit: 8,
    inactivityHoursForReachOut: 24,
    curiosityThreshold: 0.75,
    maxNewGoalsPerRun: 1,
    deliveryEnabled: true,
    deliveryMinIntervalMinutes: 10,
    deliveryMaxPerHour: 2,
    deliveryPriorityThreshold: 0.6,
    activeUserWindowMinutes: 2,
    quietHoursEnabled: false,
    quietHoursStartHour: 1,
    quietHoursEndHour: 7,
    startupGraceMinutes: 0,
  })),
}));

vi.mock("../models/userMemoryModel.js", () => ({
  getAllUserMemory: vi.fn(() => []),
}));

import { createMemoryStore } from "../services/dualRegulatorStore.js";
import { applyMemoryDecision } from "../services/memoryLifecycleManager.js";
import { runMemoryReview } from "../services/memoryCouncilService.js";
import { runCognitiveReview } from "../services/cognitiveCouncilService.js";
import {
  runCognitiveCouncilTick,
  runMemoryCouncilTick,
  startDualRegulatorSchedulers,
  stopDualRegulatorSchedulers,
} from "../services/dualRegulatorScheduler.js";
import { writeExtractedPersonalityMemories } from "../services/personalityMemoryWrite.js";
import * as memoryCouncil from "../services/memoryCouncilService.js";
import * as cognitiveCouncil from "../services/cognitiveCouncilService.js";

const PILOT_ID = 25;
const OTHER_ID = 23;
const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const SCORES = { recurrence: 2, weight: 2, utility: 2, risk: 1, freshness: 3 };

function row(id, personalityId, overrides = {}) {
  return {
    id,
    personalityId,
    content: `Fact ${id}`,
    memoryType: "preference",
    importance: 5,
    enabled: 1,
    layer: "working",
    expiresAt: new Date(NOW + (20 * DAY)).toISOString(),
    sourceType: "conversation_text",
    sourceRef: `turn-${id}`,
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

async function promotingLlm({ user }) {
  const bundle = JSON.parse(user);
  return JSON.stringify({
    rubricVersion: "1.0",
    notes: "",
    decisions: (bundle.candidates || []).map((candidate) => ({
      memoryId: String(candidate.memoryId),
      action: "promote",
      targetLayer: candidate.layer === "recent" ? "long_term" : "recent",
      confidence: 0.82,
      scores: SCORES,
      evidenceSummary: "Independent recurrence.",
      reason: "Enough evidence.",
    })),
  });
}

function tickStore(rows) {
  return {
    store: createMemoryStore(rows),
    listPersonalities: () => [...new Set(rows.map((item) => item.personalityId))].map((id) => ({ id })),
    isLlmConfigured: () => true,
    llm: promotingLlm,
    warn: vi.fn(),
  };
}

describe("phase 9 pilot isolation", () => {
  afterEach(() => {
    stopDualRegulatorSchedulers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("applies a transition only for the authorized pilot personality", async () => {
    vi.stubEnv("VOXIS_MEMORY_COUNCIL_APPLY", "1");
    vi.stubEnv("VOXIS_MEMORY_PILOT_PERSONALITY_ID", String(PILOT_ID));
    vi.stubEnv("VOXIS_MEMORY_SHADOW_PERSONALITY_ID", String(PILOT_ID));
    const harness = tickStore([row(1, PILOT_ID)]);
    const result = await runMemoryCouncilTick(NOW, harness);

    expect(result.pilotClosed).toBe(false);
    expect(harness.store.getMemory(1).layer).toBe("recent");
    expect(harness.store.listDecisions()).toEqual([
      expect.objectContaining({ applied: 1, personalityId: PILOT_ID, action: "promote" }),
    ]);
  });

  it("reviews only the shadow-scoped personality in the same tick", async () => {
    vi.stubEnv("VOXIS_MEMORY_COUNCIL_APPLY", "1");
    vi.stubEnv("VOXIS_MEMORY_PILOT_PERSONALITY_ID", String(PILOT_ID));
    vi.stubEnv("VOXIS_MEMORY_SHADOW_PERSONALITY_ID", String(PILOT_ID));
    const harness = tickStore([
      row(1, PILOT_ID),
      row(2, OTHER_ID),
      row(3, 99),
    ]);
    const result = await runMemoryCouncilTick(NOW, harness);

    expect(result.shadowClosed).toBe(false);
    expect(result.pilotClosed).toBe(false);
    expect(harness.store.getMemory(1).layer).toBe("recent");
    expect(harness.store.getMemory(2).layer).toBe("working");
    expect(harness.store.getMemory(3).layer).toBe("working");
    const decisions = harness.store.listDecisions();
    expect(decisions.map((item) => item.memoryId)).toEqual(["1"]);
    expect(decisions[0].applied).toBe(1);
    expect(result.results.filter((item) => item.reason === "outside_shadow_scope").map((item) => item.personalityId)).toEqual([
      OTHER_ID,
      99,
    ]);
  });

  it("reviews the shadow personality without applying when the pilot id is unset", async () => {
    vi.stubEnv("VOXIS_MEMORY_COUNCIL_APPLY", "1");
    vi.stubEnv("VOXIS_MEMORY_SHADOW_PERSONALITY_ID", String(PILOT_ID));
    const harness = tickStore([row(1, PILOT_ID), row(2, OTHER_ID)]);
    const result = await runMemoryCouncilTick(NOW, harness);

    expect(result.shadowClosed).toBe(false);
    expect(result.pilotClosed).toBe(true);
    expect(harness.warn).toHaveBeenCalledWith("[MemoryCouncil] pilot_closed", { reason: "invalid_or_missing" });
    expect(harness.store.getMemory(1).layer).toBe("working");
    expect(harness.store.getMemory(2).layer).toBe("working");
    expect(harness.store.listDecisions().map((item) => [item.memoryId, item.applied])).toEqual([["1", 0]]);
  });

  it("fails closed when the shadow scope is missing, blank, a list, or unknown", async () => {
    const cases = [
      { shadow: undefined, reason: "invalid_or_missing" },
      { shadow: "", reason: "invalid_or_missing" },
      { shadow: "all", reason: "invalid_or_missing" },
      { shadow: "*", reason: "invalid_or_missing" },
      { shadow: "25,23", reason: "invalid_or_missing" },
      { shadow: "0", reason: "invalid_or_missing" },
      { shadow: "025", reason: "invalid_or_missing" },
      { shadow: "999999", reason: "unknown_personality" },
    ];

    for (const item of cases) {
      vi.unstubAllEnvs();
      vi.stubEnv("VOXIS_MEMORY_COUNCIL_APPLY", "1");
      vi.stubEnv("VOXIS_MEMORY_PILOT_PERSONALITY_ID", String(PILOT_ID));
      if (item.shadow !== undefined) {
        vi.stubEnv("VOXIS_MEMORY_SHADOW_PERSONALITY_ID", item.shadow);
      }
      const harness = tickStore([row(1, PILOT_ID), row(2, OTHER_ID)]);
      const result = await runMemoryCouncilTick(NOW, harness);
      expect(result.shadowClosed, item.shadow ?? "missing").toBe(true);
      expect(harness.warn).toHaveBeenCalledWith("[MemoryCouncil] shadow_closed", { reason: item.reason });
      expect(harness.store.listDecisions()).toEqual([]);
      expect(harness.store.getMemory(1).layer).toBe("working");
      expect(harness.store.getMemory(2).layer).toBe("working");
    }
  });

  it("fails closed when the pilot id is missing, blank, a list, or unknown", async () => {
    const cases = [
      { pilot: undefined, reason: "invalid_or_missing" },
      { pilot: "", reason: "invalid_or_missing" },
      { pilot: "all", reason: "invalid_or_missing" },
      { pilot: "*", reason: "invalid_or_missing" },
      { pilot: "25,23", reason: "invalid_or_missing" },
      { pilot: "0", reason: "invalid_or_missing" },
      { pilot: "025", reason: "invalid_or_missing" },
      { pilot: "999999", reason: "unknown_personality" },
    ];

    for (const item of cases) {
      vi.unstubAllEnvs();
      vi.stubEnv("VOXIS_MEMORY_COUNCIL_APPLY", "1");
      if (item.pilot !== undefined) {
        vi.stubEnv("VOXIS_MEMORY_PILOT_PERSONALITY_ID", item.pilot);
      }
      const harness = tickStore([row(1, PILOT_ID)]);
      const result = await runMemoryCouncilTick(NOW, harness);
      expect(result.pilotClosed, item.pilot ?? "missing").toBe(true);
      expect(harness.warn).toHaveBeenCalledWith("[MemoryCouncil] pilot_closed", { reason: item.reason });
      expect(harness.store.getMemory(1).layer).toBe("working");
      expect(harness.store.listDecisions().every((decision) => decision.applied === 0)).toBe(true);
    }

    vi.unstubAllEnvs();
    vi.stubEnv("VOXIS_MEMORY_COUNCIL_APPLY", "0");
    vi.stubEnv("VOXIS_MEMORY_PILOT_PERSONALITY_ID", String(PILOT_ID));
    const namedButDisarmed = tickStore([row(4, PILOT_ID)]);
    const disarmed = await runMemoryCouncilTick(NOW, namedButDisarmed);
    expect(disarmed.pilotClosed).toBe(false);
    expect(namedButDisarmed.store.getMemory(4).layer).toBe("working");
  });

  it("rejects an unauthorized personality inside the lifecycle manager", () => {
    const store = createMemoryStore([row(2, OTHER_ID)]);
    const saves = [];
    const original = store.saveMemory.bind(store);
    store.saveMemory = (id, patch) => {
      saves.push(id);
      return original(id, patch);
    };

    const rejected = applyMemoryDecision(store, {
      reviewId: "foreign",
      memoryId: "2",
      action: "promote",
      targetLayer: "recent",
      confidence: 0.9,
      scores: SCORES,
      reason: "wrong owner",
    }, { now: NOW, personalityId: PILOT_ID });

    expect(rejected.applied).toBe(false);
    expect(rejected.rejectionReason).toBe("personality_not_authorized");
    expect(saves).toEqual([]);
    expect(store.getMemory(2).layer).toBe("working");
    expect(rejected.decision.personalityId).toBe(OTHER_ID);
    expect(rejected.decision.applied).toBe(0);
  });

  it("keeps influence shadow when its own pilot id is unset", async () => {
    vi.stubEnv("VOXIS_MEMORY_COUNCIL_APPLY", "1");
    vi.stubEnv("VOXIS_MEMORY_PILOT_PERSONALITY_ID", String(PILOT_ID));
    vi.stubEnv("VOXIS_INFLUENCE_APPLY", "1");
    const store = createMemoryStore([row(1, PILOT_ID)]);
    const memoryResult = await runMemoryReview({
      store,
      personalityId: PILOT_ID,
      candidates: store.listMemories(PILOT_ID),
      now: NOW,
      apply: true,
      llm: promotingLlm,
    });
    const influence = await runCognitiveReview({
      store,
      personalityId: PILOT_ID,
      now: NOW,
      apply: true,
      allowedSubjects: ["project continuity"],
      bundle: { tendencies: ["project continuity"] },
      signals: { delivery: true },
      llm: async () => JSON.stringify({
        adjustments: [{
          subject: "project continuity",
          direction: "lean_more",
          weight: 0.8,
          evidenceCount: 3,
          confidence: 0.7,
          expiresAt: new Date(NOW + (3 * DAY)).toISOString(),
          reason: "repeated useful replies",
        }],
      }),
    });

    expect(memoryResult.decisions[0].applied).toBe(true);
    expect(store.getMemory(1).layer).toBe("recent");
    expect(influence.influence.status).toBe("shadow");
    expect(influence.adjustments[0].effectiveWeight).toBe(0.6);
    expect(store.listInfluences(PILOT_ID)[0].status).toBe("shadow");
  });

  it("returns the chat memory write when the memory council client throws", async () => {
    const store = createMemoryStore([row(11, PILOT_ID)]);
    const before = store.getMemory(11);
    const [memoryResult, facts] = await Promise.all([
      runMemoryReview({
        store,
        personalityId: PILOT_ID,
        candidates: store.listMemories(PILOT_ID),
        now: NOW,
        apply: true,
        llm: async () => {
          throw new Error("memory council down");
        },
      }),
      writeExtractedPersonalityMemories({
        personality: { id: PILOT_ID, name: "Rick Sanchez" },
        personalityId: PILOT_ID,
        userId: 7,
        userMessage: "Keep it short.",
        assistantReply: "Yes.",
        existingFacts: [],
      }),
    ]);

    expect(memoryResult.ok).toBe(false);
    expect(memoryResult.error).toBe("llm_failed");
    expect(facts).toEqual([
      { content: "User prefers short replies.", memoryType: "preference", importance: 4 },
    ]);
    expect(store.getMemory(11).layer).toBe(before.layer);
    expect(store.getMemory(11).content).toBe(before.content);
  });

  it("finishes the cognition loop without calling either council", async () => {
    const { generateChatCompletion, isLlmConfigured } = await import("../services/llmService.js");
    isLlmConfigured.mockReturnValue(true);
    generateChatCompletion.mockResolvedValue(JSON.stringify({
      privateThoughts: ["The user may feel conflicted about work."],
      openLoops: [],
      goalCandidates: [],
      reachOut: { shouldReachOut: false },
    }));
    const { getAllPersonalities } = await import("../models/personalityModel.js");
    getAllPersonalities.mockReturnValue([{
      id: PILOT_ID,
      name: "Rick Sanchez",
      description: "Pilot",
      mood: "Neutral",
      moodState: { valence: 0.1, arousal: 0.2, dominance: 0.3 },
      creativeContext: "default",
      goals: [],
    }]);
    const memorySpy = vi.spyOn(memoryCouncil, "runMemoryReview").mockRejectedValue(new Error("memory council must not run"));
    const cognitiveSpy = vi.spyOn(cognitiveCouncil, "runCognitiveReview").mockRejectedValue(new Error("cognitive council must not run"));
    const loop = await import("../services/cognitionLoopService.js");

    const summary = await loop.runCognitionLoopOnce({ reason: "manual" });

    expect(summary.ok).toBe(true);
    expect(summary.memoryWrites).toBeGreaterThan(0);
    expect(memorySpy).not.toHaveBeenCalled();
    expect(cognitiveSpy).not.toHaveBeenCalled();
    loop.resetCognitionLoopRuntimeForTests();
  });

  it("applies one promotion and rejects the repeated decision", () => {
    const store = createMemoryStore([row(1, PILOT_ID)]);
    const decision = {
      reviewId: "once",
      memoryId: "1",
      action: "promote",
      targetLayer: "recent",
      confidence: 0.8,
      scores: SCORES,
      reason: "first",
    };
    const first = applyMemoryDecision(store, decision, { now: NOW, personalityId: PILOT_ID });
    const second = applyMemoryDecision(store, decision, { now: NOW, personalityId: PILOT_ID });

    expect(first.applied).toBe(true);
    expect(second.applied).toBe(false);
    expect(second.rejectionReason).toBe("invalid_transition");
    expect(store.listMemories(PILOT_ID)).toHaveLength(1);
    expect(store.getMemory(1).layer).toBe("recent");
    expect(store.listDecisions().filter((item) => item.applied === 1)).toHaveLength(1);
  });

  it("stops later application after the apply flag is removed", async () => {
    vi.stubEnv("VOXIS_MEMORY_COUNCIL_APPLY", "1");
    vi.stubEnv("VOXIS_MEMORY_PILOT_PERSONALITY_ID", String(PILOT_ID));
    const store = createMemoryStore([row(1, PILOT_ID)]);
    await runMemoryReview({
      store,
      personalityId: PILOT_ID,
      candidates: store.listMemories(PILOT_ID),
      now: NOW,
      apply: true,
      llm: promotingLlm,
    });
    expect(store.getMemory(1).layer).toBe("recent");

    vi.stubEnv("VOXIS_MEMORY_COUNCIL_APPLY", "0");
    const second = await runMemoryReview({
      store,
      personalityId: PILOT_ID,
      candidates: [store.getMemory(1)],
      now: NOW + DAY,
      apply: true,
      llm: promotingLlm,
    });

    expect(store.getMemory(1).layer).toBe("recent");
    expect(second.decisions[0].applied).toBe(false);
    expect(second.decisions[0].shadow).toBe(true);
    expect(store.listDecisions().filter((item) => item.applied === 1)).toHaveLength(1);
  });

  it("leaves an existing shadow decision unchanged when a later review is applied", async () => {
    vi.stubEnv("VOXIS_MEMORY_COUNCIL_APPLY", "1");
    vi.stubEnv("VOXIS_MEMORY_PILOT_PERSONALITY_ID", String(PILOT_ID));
    const store = createMemoryStore([row(1, PILOT_ID)]);
    await runMemoryReview({
      store,
      personalityId: PILOT_ID,
      candidates: store.listMemories(PILOT_ID),
      now: NOW,
      apply: false,
      llm: promotingLlm,
    });
    const original = JSON.parse(JSON.stringify(store.listDecisions()[0]));
    expect(original.applied).toBe(0);

    await runMemoryReview({
      store,
      personalityId: PILOT_ID,
      candidates: store.listMemories(PILOT_ID),
      now: NOW + 1000,
      apply: true,
      llm: promotingLlm,
    });

    const preserved = store.listDecisions().find((item) => item.decisionId === original.decisionId);
    expect(preserved).toEqual(original);
    expect(store.getMemory(1).layer).toBe("recent");
    expect(store.listDecisions().length).toBeGreaterThan(1);
  });

  it("does not arm schedulers from a pilot id alone", () => {
    vi.stubEnv("VOXIS_MEMORY_COUNCIL", "0");
    vi.stubEnv("VOXIS_COGNITIVE_COUNCIL", "0");
    vi.stubEnv("VOXIS_MEMORY_COUNCIL_APPLY", "0");
    vi.stubEnv("VOXIS_INFLUENCE_APPLY", "0");
    vi.stubEnv("VOXIS_MEMORY_LAYERS", "0");
    vi.stubEnv("VOXIS_MEMORY_PILOT_PERSONALITY_ID", String(PILOT_ID));
    const status = startDualRegulatorSchedulers();
    expect(status.memoryCouncil).toBe(false);
    expect(status.memoryApply).toBe(false);
    expect(status.influenceApply).toBe(false);
    expect(status.memoryPilotId).toBe(PILOT_ID);
    expect(status.influencePilotId).toBeNull();
    expect(status.memoryShadowId).toBeNull();
    expect(status.cognitiveShadowId).toBeNull();
  });

  it("does not arm schedulers or application from a shadow id alone", () => {
    vi.stubEnv("VOXIS_MEMORY_COUNCIL", "0");
    vi.stubEnv("VOXIS_COGNITIVE_COUNCIL", "0");
    vi.stubEnv("VOXIS_MEMORY_COUNCIL_APPLY", "0");
    vi.stubEnv("VOXIS_INFLUENCE_APPLY", "0");
    vi.stubEnv("VOXIS_MEMORY_SHADOW_PERSONALITY_ID", String(PILOT_ID));
    vi.stubEnv("VOXIS_COGNITIVE_SHADOW_PERSONALITY_ID", String(PILOT_ID));
    const status = startDualRegulatorSchedulers();
    expect(status.memoryCouncil).toBe(false);
    expect(status.cognitiveCouncil).toBe(false);
    expect(status.memoryApply).toBe(false);
    expect(status.influenceApply).toBe(false);
    expect(status.memoryPilotId).toBeNull();
    expect(status.influencePilotId).toBeNull();
    expect(status.memoryShadowId).toBe(PILOT_ID);
    expect(status.cognitiveShadowId).toBe(PILOT_ID);
  });

  it("does not let the memory shadow id authorize a cognitive review", async () => {
    vi.stubEnv("VOXIS_MEMORY_SHADOW_PERSONALITY_ID", String(PILOT_ID));
    vi.stubEnv("VOXIS_INFLUENCE_APPLY", "1");
    vi.stubEnv("VOXIS_INFLUENCE_PILOT_PERSONALITY_ID", String(PILOT_ID));
    const harness = tickStore([
      row(1, PILOT_ID, {
        memoryType: "reach_out_delivery",
        createdAt: new Date(NOW - 1000).toISOString(),
      }),
      row(2, OTHER_ID, {
        memoryType: "reach_out_delivery",
        createdAt: new Date(NOW - 1000).toISOString(),
      }),
    ]);
    const result = await runCognitiveCouncilTick(NOW, harness);

    expect(result.shadowClosed).toBe(true);
    expect(harness.warn).toHaveBeenCalledWith("[CognitiveCouncil] shadow_closed", { reason: "invalid_or_missing" });
    expect(harness.store.listInfluences()).toEqual([]);
    expect(harness.store.listCognitiveReviews()).toEqual([]);
  });

  it("stores a cognitive review as shadow when only its own scope matches", async () => {
    vi.stubEnv("VOXIS_COGNITIVE_SHADOW_PERSONALITY_ID", String(PILOT_ID));
    vi.stubEnv("VOXIS_INFLUENCE_APPLY", "1");
    const harness = tickStore([
      row(1, PILOT_ID, {
        memoryType: "reflection",
        content: "project continuity",
        createdAt: new Date(NOW - 1000).toISOString(),
      }),
      row(2, PILOT_ID, {
        memoryType: "reach_out_delivery",
        content: "sent a note",
        createdAt: new Date(NOW - 1000).toISOString(),
      }),
      row(3, OTHER_ID, {
        memoryType: "reach_out_delivery",
        content: "other delivery",
        createdAt: new Date(NOW - 1000).toISOString(),
      }),
    ]);
    harness.llm = async () => JSON.stringify({
      adjustments: [{
        subject: "project continuity",
        direction: "lean_more",
        weight: 0.9,
        evidenceCount: 3,
        confidence: 0.7,
        expiresAt: new Date(NOW + (3 * DAY)).toISOString(),
        reason: "repeated useful replies",
      }],
    });
    const result = await runCognitiveCouncilTick(NOW, harness);

    expect(result.shadowClosed).toBe(false);
    expect(result.pilotClosed).toBe(true);
    expect(harness.store.listInfluences().map((item) => [item.personalityId, item.status])).toEqual([
      [PILOT_ID, "shadow"],
    ]);
    expect(harness.store.listInfluences(PILOT_ID)[0].adjustments[0].effectiveWeight).toBe(0.6);
    expect(result.results.some((item) => item.personalityId === OTHER_ID && item.reason === "outside_shadow_scope")).toBe(true);
  });
});
