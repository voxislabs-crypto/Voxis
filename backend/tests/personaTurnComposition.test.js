import { describe, expect, it, vi } from "vitest";

vi.mock("../services/relationalEngagement.js", () => ({
  initEngagementState: vi.fn(() => ({ score: 0 })),
  classifyEngagementSignal: vi.fn(() => "interest"),
  stepEngagement: vi.fn(() => ({ score: 1 })),
  engagementToPromptFragment: vi.fn(() => "ENGAGEMENT"),
}));

vi.mock("../services/residualContinuity.js", () => ({
  assessResidualContinuity: vi.fn(() => ({ active: true })),
  resolveResidualNote: vi.fn(() => "RESIDUAL"),
}));

vi.mock("../services/expressionSampler.js", () => ({
  sampleMicroVariation: vi.fn(() => ({ note: "MICRO-VARIATION" })),
}));

vi.mock("../services/singingEngine.js", () => ({
  normalizeSingingProfile: vi.fn(() => ({ archetype: "test", baseSingingAffinity: 0.2 })),
  buildSingingInstruction: vi.fn(() => "SINGING"),
}));

vi.mock("../services/emotionMemoryDrift.js", () => ({
  checkSingingTrigger: vi.fn(() => ({ shouldSing: true, totalPressure: 1 })),
}));

vi.mock("../services/moodEngine.js", () => ({
  moodToPromptFragment: vi.fn(() => "MOOD"),
}));

const { buildPersonaTurnComposition } = await import("../services/personaTurnComposition.js");

describe("canonical persona turn composition", () => {
  it("emits the same ordered behavior contract independently of delivery channel", () => {
    const personality = { id: 7, name: "Ara", relationalEngagement: {} };
    const input = {
      personality,
      message: "That was helpful, thank you.",
      mood: { valence: 0.4, arousal: 0.3, dominance: 0.2 },
      moodBaseline: { valence: 0, arousal: 0, dominance: 0 },
      moodLabel: "warm",
      loadedMoodHistory: [{ valence: -0.3 }],
      perUserMood: { moodState: { valence: 0.4 } },
      userId: 42,
      driftState: { joy: { singingPressure: 1 } },
      turnIndex: 12,
      sessionKind: "signed-in",
    };

    const textComposition = buildPersonaTurnComposition({ ...input });
    const voiceComposition = buildPersonaTurnComposition({ ...input });

    expect(textComposition.ordered).toEqual([
      "MOOD",
      "ENGAGEMENT",
      "RESIDUAL",
      "MICRO-VARIATION",
      "SINGING",
    ]);
    expect(voiceComposition.ordered).toEqual(textComposition.ordered);
    expect(textComposition.fragments).toEqual(voiceComposition.fragments);
    expect(textComposition.singing.active).toBe(true);
  });

  it("does not emit persona behavior fragments for the Voxis Guide", () => {
    const composition = buildPersonaTurnComposition({
      personality: { id: 1, name: "Voxis Guide" },
      message: "Hello.",
      mood: { valence: 0, arousal: 0, dominance: 0 },
      moodBaseline: { valence: 0, arousal: 0, dominance: 0 },
      moodLabel: "neutral",
      isVoxisGuide: true,
    });

    expect(composition.ordered).toEqual([]);
  });
});
