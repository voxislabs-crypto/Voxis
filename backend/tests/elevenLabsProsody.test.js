import { describe, expect, it } from "vitest";
import { buildElevenLabsVoiceSettings } from "../services/ttsService.js";

describe("ElevenLabs prosody controls", () => {
  it("sends the compiled rate to supported v2 models", () => {
    const settings = buildElevenLabsVoiceSettings({
      rate: 1.16,
      stability: 0.42,
      similarityBoost: 0.8,
      style: 0.66,
    }, "eleven_multilingual_v2");

    expect(settings.speed).toBe(1.16);
    expect(settings.style).toBe(0.66);
    expect(settings.stability).toBe(0.42);
    expect(settings.similarity_boost).toBe(0.8);
  });

  it("omits speed for Eleven v3 and style/speed for Eleven v4", () => {
    const v3 = buildElevenLabsVoiceSettings({ rate: 1.15, style: 0.7 }, "eleven_v3");
    const v4 = buildElevenLabsVoiceSettings({ rate: 1.15, style: 0.7 }, "eleven_v4");

    expect(v3.style).toBe(0.7);
    expect(v3).not.toHaveProperty("speed");
    expect(v4).not.toHaveProperty("style");
    expect(v4).not.toHaveProperty("speed");
  });

  it("bounds supported speed to the provider's standard range", () => {
    expect(buildElevenLabsVoiceSettings({ rate: 1.8 }, "eleven_multilingual_v2").speed).toBe(1.2);
    expect(buildElevenLabsVoiceSettings({ rate: 0.4 }, "eleven_multilingual_v2").speed).toBe(0.7);
  });
});
