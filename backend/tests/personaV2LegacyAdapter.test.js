import { describe, expect, it } from "vitest";
import { loadPersonaV2Contract } from "../services/personaV2Normalization.js";
import { buildPersonaV2EnvelopeFromLegacy } from "../services/personaV2LegacyAdapter.js";

describe("Persona V2 legacy read adapter", () => {
  it("maps legacy authored fields and excludes runtime state, secrets, and local artifact paths", async () => {
    const contract = await loadPersonaV2Contract();
    const envelope = buildPersonaV2EnvelopeFromLegacy({
      id: 501,
      name: "Legacy Joker",
      description: "A controlled fixture.",
      mood: "cold",
      gender: "masculine",
      creativeContext: "narrative_antagonist",
      narrativeMode: 1,
      sourceQuery: "Joker source",
      sourceUrls: ["https://example.com/joker"],
      researchSummary: "Research notes.",
      researchSources: [],
      traits: ["cynical"],
      quirks: ["laughs at chaos"],
      speechStyle: "dry",
      notablePhrases: [],
      behaviorRules: ["Never explain the joke."],
      goals: ["Create chaos"],
      values: ["anarchy"],
      bigFiveProfile: {
        openness: 0.8,
        conscientiousness: 0.4,
        extraversion: 0.7,
        agreeableness: 0.1,
        neuroticism: 0.8,
      },
      alignmentProfile: { enabled: true, alignment: "chaotic_evil" },
      responseFocusProfile: {
        defaultLens: "balanced",
        lenses: [{
          id: "chaos", label: "Chaos", weight: 0.8, priority: ["humor"],
          triggers: { emotions: [], intents: [], topics: ["chaos"] },
          styleHints: ["dark humor"], antiPatterns: ["earnestness"], cooldown: 0.2,
        }],
      },
      expressionProfile: { preset: "rogue", calmness: 0.2, intensity: 0.9, blinkRate: 0.4, gazeDrift: 0.8 },
      expressionStyle: { sentenceStyle: "clipped", interruptionRate: 0, energy: "high", rules: [] },
      moodBaseline: { valence: -0.4, arousal: 0.6, dominance: 0.7 },
      moodSensitivity: 1.2,
      stateFlaws: {},
      voiceProfile: {
        enabled: true,
        engine: "fish",
        fishReferenceId: "voice-ref-1",
        piperModelPath: "C:/private/models/voice.onnx",
        selectedVoiceSample: { path: "C:/private/audio/sample.wav" },
        apiKey: "must-not-escape",
      },
      singingProfile: {
        archetype: "expressive",
        baseSingingAffinity: 0.4,
        emotionalAmplifiers: { joy: 0.8 },
        lyricalStyle: "poetic-fragments",
        voiceBreakRule: "only-at-peak",
      },
      avatarImageUrl: "https://example.com/avatar.png",
      moodState: { valence: 0.9 },
      emotionDrift: { anger: 0.8 },
      llmConfig: { apiKey: "private-secret" },
      systemPrompt: "Generated prompt must not enter PersonaSpec.",
      prosodyTemplatePath: "C:/private/prosody.json",
      voiceSampleAnalysis: { private: true },
      cloneReferenceClipPath: "C:/private/clone.wav",
    }, contract);

    expect(envelope.schemaVersion).toBe(1);
    expect(envelope.personaId).toBe(501);
    expect(envelope.spec.identity.name).toBe("Legacy Joker");
    expect(envelope.spec.identity.narrativeMode).toBe(true);
    expect(envelope.spec.behavior.values).toEqual(["anarchy"]);
    expect(envelope.spec.cognition.responseFocusProfile.mode).toBe("custom");
    expect(envelope.spec.expression.expressionStyle.cadenceRegulator.mode).toBe("adaptive");
    expect(envelope.spec.voice.profile.fishReferenceId).toBe("voice-ref-1");
    expect(envelope.spec.voice.profile).not.toHaveProperty("piperModelPath");
    expect(envelope.spec.voice.profile).not.toHaveProperty("selectedVoiceSample");
    expect(envelope.spec.voice.profile).not.toHaveProperty("apiKey");
    expect(envelope.spec).not.toHaveProperty("moodState");
    expect(envelope.spec).not.toHaveProperty("emotionDrift");
    expect(envelope.spec).not.toHaveProperty("llmConfig");
    expect(envelope.spec).not.toHaveProperty("systemPrompt");
    expect(envelope.spec).not.toHaveProperty("prosodyTemplatePath");
    expect(envelope.provenance["identity.name"].origin).toBe("imported");
    expect(envelope.provenance["identity.name"].confidence).toBeNull();
    expect(envelope.provenance["voice.profile"].origin).toBe("imported");
  });

  it("maps legacy missing response-focus mode to auto without disabling it", async () => {
    const contract = await loadPersonaV2Contract();
    const envelope = buildPersonaV2EnvelopeFromLegacy({
      id: 502,
      name: "Default Focus",
      description: "No configured lenses.",
      responseFocusProfile: { defaultLens: "balanced", lenses: [] },
    }, contract);

    expect(envelope.spec.cognition.responseFocusProfile.mode).toBe("auto");
    expect(envelope.spec.cognition.responseFocusProfile.lenses).toEqual([]);
  });

  it("rejects malformed legacy authored values instead of silently clamping them", async () => {
    const contract = await loadPersonaV2Contract();
    expect(() => buildPersonaV2EnvelopeFromLegacy({
      id: 503,
      name: "Out of Range",
      description: "Must fail.",
      bigFiveProfile: { openness: 1.8 },
    }, contract)).toThrow("cannot be represented");
  });
});
