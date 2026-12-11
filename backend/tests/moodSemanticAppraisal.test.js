import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  adjudicateMoodShift: vi.fn(),
}));

vi.mock("../services/llmService.js", () => ({
  isMoodAdjudicationEnabled: () => true,
  adjudicateMoodShift: mocks.adjudicateMoodShift,
}));

import { moodToPromptFragment, stepMoodDetailed } from "../services/moodEngine.js";

const BASELINE = { valence: 0, arousal: 0, dominance: 0 };
const PERSONALITY = {
  id: 910435,
  name: "Dark Ara Temp",
  creativeContext: "narrative_antagonist",
  traits: ["independent", "measured"],
};

const SEMANTIC_RESULT = {
  valenceImpact: 0.12,
  arousalImpact: 0.08,
  dominanceImpact: 0.05,
  confidence: 0.91,
  rationale: "The user explicitly reassures the persona about continuity and identity.",
  appraisal: {
    cue: "identity reassurance",
    personaRead: "The user distinguishes expressive adaptation from changing the persona's underlying identity.",
    emotionFamily: "engaged collaboration",
    continuity: "new",
  },
};

describe("semantic mood appraisal integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.adjudicateMoodShift.mockResolvedValue(SEMANTIC_RESULT);
  });

  it("runs semantic appraisal when a neutral social label masks meaningful affective or identity context", async () => {
    const message = "I feel exposed, and I need to understand whether changing this architecture changes who you are.";
    const turnPerformance = { recordProviderAttempt: vi.fn() };
    const result = await stepMoodDetailed({
      currentMood: { ...BASELINE },
      baseline: BASELINE,
      message,
      personality: PERSONALITY,
      turnId: "semantic-neutral-mismatch-1",
      userId: 8,
      personalityId: 910435,
      turnPerformance,
      nowMs: 1_800_000_000_000,
    });

    expect(result.diagnostics.signal.type).toBe("neutral");
    expect(result.diagnostics.ambiguous).toBe(false);
    expect(result.diagnostics.semanticAppraisalRequired).toBe(true);
    expect(result.diagnostics.adjudicationInvocationCount).toBe(1);
    expect(mocks.adjudicateMoodShift).toHaveBeenCalledWith(expect.objectContaining({ turnPerformance }));
    expect(result.mood.emotionalState.appraisal.cue).toBe("neutral");
    expect(result.mood.emotionalState.semanticAppraisal).toMatchObject({
      cue: "identity reassurance",
      emotionFamily: "engaged collaboration",
      confidence: 0.91,
      source: "semantic_adjudication",
    });
    expect(result.mood.emotionalState.appraisalSource).toBe("semantic_adjudication");

    const prompt = moodToPromptFragment(result.mood, BASELINE, "implicit", {
      personality: PERSONALITY,
      message,
    });
    expect(prompt).toContain("Cue: identity reassurance");
    expect(prompt).toContain("Persona reading: The user distinguishes expressive adaptation");
    expect(prompt).toContain("Interpreted emotional color: engaged collaboration");
  });

  it("does not invoke semantic appraisal for an ordinary neutral turn", async () => {
    const result = await stepMoodDetailed({
      currentMood: { ...BASELINE },
      baseline: BASELINE,
      message: "Tell me about the weather.",
      personality: PERSONALITY,
      turnId: "semantic-neutral-mismatch-2",
      userId: 8,
      personalityId: 910435,
      nowMs: 1_800_000_001_000,
    });

    expect(result.diagnostics.signal.type).toBe("neutral");
    expect(result.diagnostics.semanticAppraisalRequired).toBe(false);
    expect(result.diagnostics.adjudicationInvocationCount).toBe(0);
    expect(mocks.adjudicateMoodShift).not.toHaveBeenCalled();
    expect(result.mood.emotionalState.semanticAppraisal).toBeNull();
  });

  it("carries a semantic appraisal through a neutral turn while emotional carryover remains active", async () => {
    const priorAppraisal = {
      cue: "identity reassurance",
      personaRead: "The user distinguishes expressive adaptation from identity change.",
      emotionFamily: "engaged collaboration",
      continuity: "new",
      confidence: 0.91,
      rationale: "Explicit reassurance.",
      source: "semantic_adjudication",
    };
    const currentMood = {
      ...BASELINE,
      affectUpdatedAt: new Date(1_800_000_002_000).toISOString(),
      emotionalState: {
        active: true,
        archetype: "villainous",
        signal: "challenge",
        emotionFamily: "guarded attention",
        intensity: 2,
        carryoverTurnsRemaining: 2,
        styleMarkers: ["natural cadence"],
        semanticAppraisal: priorAppraisal,
      },
    };

    const result = await stepMoodDetailed({
      currentMood,
      baseline: BASELINE,
      message: "Tell me about the weather.",
      personality: PERSONALITY,
      turnId: "semantic-neutral-mismatch-3",
      userId: 8,
      personalityId: 910435,
      nowMs: 1_800_000_003_000,
    });

    expect(result.mood.emotionalState.semanticAppraisal).toMatchObject({
      cue: "identity reassurance",
      emotionFamily: "engaged collaboration",
      continuity: "carried",
    });
    expect(result.mood.emotionalState.appraisalSource).toBe("semantic_adjudication");
  });
});
