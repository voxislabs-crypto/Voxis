import { describe, expect, it } from "vitest";

import { applyMoodToVoice, buildEmotionalVoiceInstruction } from "../services/moodVoice.js";

describe("moodVoice applyMoodToVoice", () => {
  it("increases rate at high arousal", () => {
    const profile = applyMoodToVoice({ rate: 1, pitch: 1 }, { arousal: 0.8, dominance: 0 });
    expect(profile.rate).toBeGreaterThan(1);
  });

  it("decreases rate at low arousal", () => {
    const profile = applyMoodToVoice({ rate: 1, pitch: 1 }, { arousal: -0.6, dominance: 0 });
    expect(profile.rate).toBeLessThan(1);
  });

  it("uses a confident semantic appraisal for TTS emotion hints before the rule-based family", () => {
    const hint = buildEmotionalVoiceInstruction({
      valence: -0.4,
      arousal: 0.7,
      dominance: -0.2,
      emotionalState: {
        active: true,
        signal: "neutral",
        emotionFamily: "cooling restraint",
        intensity: 3,
        semanticAppraisal: {
          cue: "positive recognition",
          personaRead: "The exchange is affirming.",
          emotionFamily: "excited delight",
          continuity: "new",
          confidence: 0.9,
        },
      },
    }, { name: "Ara" });

    expect(hint).toContain("excited delight");
  });

  it("reduces pitch at high dominance", () => {
    const profile = applyMoodToVoice({ rate: 1, pitch: 1 }, { arousal: 0, dominance: 0.8 });
    expect(profile.pitch).toBeLessThan(1);
  });
});