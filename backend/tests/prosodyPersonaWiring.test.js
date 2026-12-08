import { beforeEach, describe, expect, it } from "vitest";
import { compileProsodyEnvelope, applyGenericProsodyText, deriveSynthesizedProsodyBaseline } from "../services/prosodyCompiler.js";
import { deriveProsodyTemplate } from "../services/prosodyExtractionService.js";
import {
  clearTtsCache,
  readReusableTtsClip,
  rememberTtsClip,
} from "../../frontend/src/utils/ttsCache.js";

describe("persona prosody extraction wiring", () => {
  it("builds distinct synthesized prosody baselines when no reference audio exists", () => {
    const energetic = deriveSynthesizedProsodyBaseline({ speechStyle: "chaotic, fast, unpredictable", traits: ["high energy"] });
    const deliberate = deriveSynthesizedProsodyBaseline({ speechStyle: "calm, measured, deliberate", traits: ["gentle"] });
    expect(energetic.origin).toBe("synthesized");
    expect(energetic.cadence.label).toBe("rapid");
    expect(deliberate.cadence.label).toBe("deliberate");

    const energeticEnvelope = compileProsodyEnvelope({
      personality: { speechStyle: "chaotic, fast, unpredictable" },
      mood: { arousal: 0, dominance: 0 },
      voiceProfile: { rate: 1 },
    });
    const deliberateEnvelope = compileProsodyEnvelope({
      personality: { speechStyle: "calm, measured, deliberate" },
      mood: { arousal: 0, dominance: 0 },
      voiceProfile: { rate: 1 },
    });
    expect(energeticEnvelope.cadenceLabel).toBe("rapid");
    expect(deliberateEnvelope.cadenceLabel).toBe("deliberate");
    expect(energeticEnvelope.targetRate).toBeGreaterThan(deliberateEnvelope.targetRate);
    expect(energeticEnvelope.profileOrigin).toBe("synthesized");
    expect(energeticEnvelope.profileConfidence).toBe(0.45);
    expect(energeticEnvelope.synthesizedFallback).toBe(true);
    expect(energeticEnvelope.acoustic).toBeNull();
  });

  it("preserves extracted provenance for legacy templates with a stored source URL", () => {
    const envelope = compileProsodyEnvelope({
      personality: {
        prosodySourceUrl: "uploaded:reference.wav",
        prosodyTemplate: {
          cadence: { label: "balanced", avgPauseSeconds: 0.3 },
          rhythm: { label: "balanced", speechDensity: 0.64 },
          prosody: { contour: "balanced", intensity: "medium" },
        },
      },
      mood: { arousal: 0, dominance: 0 },
      voiceProfile: { rate: 1 },
    });

    expect(envelope.profileOrigin).toBe("extracted");
    expect(envelope.synthesizedFallback).toBe(false);
  });

  it("does not infer rapid cadence when no pause events were measured", () => {
    const template = deriveProsodyTemplate({
      sourceUrl: "uploaded:test.wav",
      durationSeconds: 20,
      pauseDurations: [],
    });

    expect(template.cadence.label).toBe("balanced");
    expect(template.cadence.pauseCount).toBe(0);
  });

  it("lets extracted cadence, contour, and intensity shape the compiled persona envelope", () => {
    const common = {
      mood: { arousal: 0, dominance: 0 },
      voiceProfile: { rate: 1, stability: 0.5, style: 0.5 },
      directedText: "This is an important conclusion.",
      personality: { notablePhrases: ["important"] },
    };
    const energetic = compileProsodyEnvelope({
      ...common,
      personality: {
        ...common.personality,
        prosodyTemplate: {
          cadence: { label: "rapid", avgPauseSeconds: 0.18 },
          rhythm: { label: "dense", speechDensity: 0.9 },
          prosody: { contour: "spiky", intensity: "high" },
        },
      },
    });
    const measured = compileProsodyEnvelope({
      ...common,
      personality: {
        ...common.personality,
        prosodyTemplate: {
          cadence: { label: "deliberate", avgPauseSeconds: 0.7 },
          rhythm: { label: "spaced", speechDensity: 0.4 },
          prosody: { contour: "elongated", intensity: "low" },
        },
      },
    });

    expect(energetic.phrasing).toBe("bursty");
    expect(measured.phrasing).toBe("measured");
    expect(energetic.targetRate).toBeGreaterThan(measured.targetRate);
    expect(energetic.intensity).toBeGreaterThan(measured.intensity);
    expect(energetic.provider.fish.targetRate).toBe(energetic.targetRate);
    expect(energetic.provider.fish.pauseSeconds).toBeGreaterThan(0);
  });

  it("uses the Fish provider's explicit uppercase-only emphasis settings", () => {
    const envelope = compileProsodyEnvelope({
      personality: {
        notablePhrases: ["important"],
        prosodyTemplate: {
          cadence: { label: "rapid", avgPauseSeconds: 0.2 },
          rhythm: { label: "dense", speechDensity: 0.9 },
          prosody: { contour: "spiky", intensity: "high" },
        },
      },
      mood: { arousal: 0.1, dominance: 0.1 },
      voiceProfile: { rate: 1 },
      directedText: "This is an important point.",
    });
    const fish = envelope.provider.fish;
    const shaped = applyGenericProsodyText("This is an important point.", envelope, {
      phrasing: fish.phrasing,
      pauseSeconds: fish.pauseSeconds,
      emphasisMode: fish.emphasisMode,
    });

    expect(fish.emphasisMode).toBe("uppercase");
    expect(shaped).toContain("IMPORTANT");
    expect(shaped).not.toContain("IMPORTANT,");
  });

  it("propagates measured pitch contour, energy dynamics, and speech rate into the persona envelope", () => {
    const common = {
      mood: { arousal: 0, dominance: 0 },
      voiceProfile: { rate: 1, stability: 0.5, style: 0.5 },
      directedText: "A measured source voice.",
      personality: {
        prosodyTemplate: {
          cadence: { label: "balanced", avgPauseSeconds: 0.28 },
          rhythm: { label: "balanced", speechDensity: 0.64 },
          prosody: { contour: "balanced", intensity: "medium" },
        },
      },
    };
    const baseline = compileProsodyEnvelope(common);
    const acoustic = compileProsodyEnvelope({
      ...common,
      personality: {
        ...common.personality,
        prosodyTemplate: {
          ...common.personality.prosodyTemplate,
          acoustic: {
            available: true,
            method: "praat",
            medianF0Hz: 148,
            pitchRangeSemitones: 7.2,
            pitchContour: "variable",
            voicedRatio: 0.84,
            medianEnergyDb: -18,
            energyRangeDb: 20,
            estimatedSyllablesPerSecond: 7.5,
            confidence: 0.92,
          },
        },
      },
    });

    expect(acoustic.acoustic.pitchContour).toBe("variable");
    expect(acoustic.phrasing).toBe("bursty");
    expect(acoustic.targetRate).toBeGreaterThan(baseline.targetRate);
    expect(acoustic.intensity).toBeGreaterThan(baseline.intensity);
    expect(acoustic.confidence).toBeGreaterThan(baseline.confidence);
    expect(acoustic.provider.cloud.instructions).toContain("variable intonation");
  });

  it("uses measured voice-sample density when template cadence and rhythm labels are absent", () => {
    const common = {
      mood: { arousal: 0, dominance: 0 },
      voiceProfile: { rate: 1 },
      directedText: "Measured source voice.",
      personality: { prosodyTemplate: { cadence: {}, rhythm: {} } },
    };
    const dense = compileProsodyEnvelope({
      ...common,
      personality: { ...common.personality, voiceSampleAnalysis: { analysis: { averageDensity: 0.9 } } },
    });
    const spaced = compileProsodyEnvelope({
      ...common,
      personality: { ...common.personality, voiceSampleAnalysis: { analysis: { averageDensity: 0.4 } } },
    });

    expect(dense.rhythmLabel).toBe("dense");
    expect(spaced.rhythmLabel).toBe("spaced");
    expect(dense.targetRate).toBeGreaterThan(spaced.targetRate);
  });

  describe("prosody-aware clip cache", () => {
    beforeEach(() => clearTtsCache());

    it("keeps chosen-engine aliases scoped to the extracted persona prosody", () => {
      const elevenLabsProfile = {
        engine: "elevenlabs",
        elevenLabsVoiceId: "el-voice",
        elevenLabsModel: "eleven_multilingual_v2",
        cartesiaVoiceId: "cartesia-voice",
        cartesiaModel: "sonic-3",
      };
      const cartesiaProfile = {
        engine: "cartesia",
        cartesiaVoiceId: "cartesia-voice",
        cartesiaModel: "sonic-3",
      };
      const before = { prosodyTemplate: { cadence: { label: "balanced" } }, prosodyUpdatedAt: "before" };
      const after = { prosodyTemplate: { cadence: { label: "rapid" } }, prosodyUpdatedAt: "after" };
      rememberTtsClip(43, "Alias line.", elevenLabsProfile, {
        blob: new Blob(["audio"]),
        telemetry: { chosenEngine: "cartesia", fallbackUsed: true },
      }, { prosodyProfile: before });

      expect(readReusableTtsClip(43, "Alias line.", cartesiaProfile, before)?.blob).toBeInstanceOf(Blob);
      expect(readReusableTtsClip(43, "Alias line.", cartesiaProfile, after)).toBeNull();
    });

    it("does not reuse a clip generated before the persona prosody template changed", () => {
      const voiceProfile = {
        engine: "cartesia",
        cartesiaVoiceId: "voice-a",
        cartesiaModel: "sonic-3",
      };
      const before = {
        prosodyTemplate: { cadence: { label: "balanced" } },
        prosodyUpdatedAt: "2026-12-01T00:00:00.000Z",
      };
      const after = {
        prosodyTemplate: { cadence: { label: "deliberate" } },
        prosodyUpdatedAt: "2026-12-07T00:00:00.000Z",
      };
      rememberTtsClip(42, "Hello there.", voiceProfile, {
        blob: new Blob(["audio"]),
        telemetry: { chosenEngine: "cartesia" },
      }, { prosodyProfile: before });

      expect(readReusableTtsClip(42, "Hello there.", voiceProfile, before)?.blob).toBeInstanceOf(Blob);
      expect(readReusableTtsClip(42, "Hello there.", voiceProfile, after)).toBeNull();
    });
  });
});
