import { describe, expect, it } from "vitest";
import { interpretEmotionSpectrum as interpretBackend } from "../services/emotionSpectrum.js";
import { interpretEmotionSpectrum as interpretFrontend } from "../../frontend/src/lib/emotionSpectrum.js";

describe("emotion spectrum calibration", () => {
  it("keeps moderately negative, moderately activated affect out of the red zone", () => {
    const mood = { valence: -0.292, arousal: 0.332, dominance: 0.334 };
    const result = interpretBackend(mood);

    expect(result.zone.key).toBe("blue");
    expect(result.primaryEmotion).toBe("Disappointed");
    expect(result.intensity).toBeLessThan(0.5);
  });

  it("reserves red for strongly negative and highly activated affect", () => {
    const result = interpretBackend({ valence: -0.7, arousal: 0.8, dominance: 0.5 });

    expect(result.zone.key).toBe("red");
    expect(result.primaryEmotion).toBe("Furious");
  });

  it("distinguishes positive low-activation and high-activation states", () => {
    expect(interpretBackend({ valence: 0.5, arousal: 0.1, dominance: 0.2 }).zone.key).toBe("green");
    expect(interpretBackend({ valence: 0.5, arousal: 0.6, dominance: 0.2 }).zone.key).toBe("yellow");
  });

  it("keeps backend and chat-page zone interpretation in parity", () => {
    const samples = [
      { valence: -0.292, arousal: 0.332, dominance: 0.334 },
      { valence: -0.7, arousal: 0.8, dominance: 0.5 },
      { valence: 0.5, arousal: 0.1, dominance: 0.2 },
      { valence: 0.5, arousal: 0.6, dominance: 0.2 },
      { valence: 0, arousal: 0, dominance: 0 },
    ];

    for (const mood of samples) {
      const frontend = interpretFrontend(mood);
      const backend = interpretBackend(mood);
      expect(frontend.zone).toMatchObject({
        key: backend.zone.key,
        label: backend.zone.label,
        accent: backend.zone.accent,
      });
      expect(frontend.primaryEmotion).toBe(backend.primaryEmotion);
      expect(frontend.nuance).toBe(backend.nuance);
      expect(frontend.displayLabel).toBe(backend.displayLabel);
      expect(frontend.intensity).toBe(backend.intensity);
      expect(frontend.normalized).toEqual(backend.normalized);
    }
  });
});
