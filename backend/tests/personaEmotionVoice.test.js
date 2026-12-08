import { describe, expect, it } from "vitest";

import { buildEmotionalVoiceInstruction } from "../services/moodVoice.js";

describe("persona emotion voice integration", () => {
  it("uses the shared persona emotion interpretation for expressive voice cues", () => {
    const instruction = buildEmotionalVoiceInstruction({
      valence: 0.6,
      arousal: 0.7,
      dominance: 0.4,
      emotionalState: {
        active: true,
        emotionFamily: "excited delight",
        signal: "praise",
        intensity: 3,
      },
    }, { name: "Ara", speechStyle: "warm and playful" });

    expect(instruction).toContain("excited delight");
    expect(instruction).toContain("enthusiasm");
  });
});
