import { afterEach, describe, expect, it, vi } from "vitest";

import { buildSpeechPacket, stylizeSpeech } from "../services/speechDirector.js";

describe("speechDirector stylizeSpeech", () => {
  it("keeps neutral text readable and unchanged for neutral profiles", () => {
    const result = stylizeSpeech("We should review the deployment plan.", {
      traits: ["analytical"],
      moodState: { arousal: 0, dominance: 0 },
      expressionStyle: { energy: "medium", sentenceStyle: "balanced", rules: [] },
    });

    expect(result).toBe("We should review the deployment plan.");
  });

  it("injects sarcastic pauses and emphasis for dominant sarcastic personas", () => {
    const result = stylizeSpeech("Yeah, genius, that is exactly what I said.", {
      traits: ["sarcastic", "commanding", "chaotic"],
      behaviorRules: ["Use obvious callouts for emphasis"],
      notablePhrases: [],
      moodState: { arousal: 0.4, dominance: 0.7 },
      expressionStyle: { energy: "high", sentenceStyle: "sharp", rules: ["dry wit"] },
    });

    expect(result).toBe("Yeah... GENIUS... that is EXACTLY what I said.");
  });

  it("converts punctuation to calmer pacing for low arousal profiles", () => {
    const result = stylizeSpeech("I hear you! We can take this slowly.", {
      traits: ["calm"],
      moodState: { arousal: -0.5, dominance: 0 },
      expressionStyle: { energy: "low", sentenceStyle: "measured", rules: [] },
    });

    expect(result).toBe("I hear you... We can take this slowly...");
  });

  it("adds bursty pacing and energetic endings for chaotic high arousal profiles", () => {
    const result = stylizeSpeech("Right, we move now, no delays.", {
      traits: ["chaotic"],
      moodState: { arousal: 0.8, dominance: 0.1 },
      expressionStyle: { energy: "very_high", sentenceStyle: "bursty", rules: [] },
    });

    expect(result).toBe("Right... we move now... no delays!");
  });

  it("allows explicit mood override when provided", () => {
    const result = stylizeSpeech(
      "I understand what you mean.",
      {
        traits: ["analytical"],
        expressionStyle: { energy: "medium", sentenceStyle: "balanced", rules: [] },
      },
      { arousal: -0.6, dominance: 0 },
    );

    expect(result).toBe("I understand what you mean...");
  });

  it("preserves literal hedging and technical phrasing in precision mode", () => {
    const result = stylizeSpeech(
      "Maybe set PORT=3101 and keep the JSON payload unchanged.",
      {
        traits: ["commanding", "sarcastic"],
        moodState: { arousal: 0.8, dominance: 0.7 },
        expressionStyle: { energy: "very_high", sentenceStyle: "sharp", rules: ["dry wit"] },
      },
      null,
      { styleMode: "precision" },
    );

    expect(result).toBe("Maybe set PORT=3101 and keep the JSON payload unchanged.");
  });

  it("suppresses notable phrase append for kokoro tts mode", () => {
    const personality = {
      name: "Injector",
      notablePhrases: ["you call that a plan?"],
      moodState: { arousal: 0.2, dominance: 0.1 },
      expressionStyle: { energy: "medium", sentenceStyle: "balanced", rules: [] },
    };

    let injectedInput = null;
    for (let index = 0; index < 200; index += 1) {
      const candidate = `seed probe ${index}`;
      const withCartesia = stylizeSpeech(candidate, personality, null, { ttsEngine: "cartesia" });
      if (withCartesia.endsWith("you call that a plan?")) {
        injectedInput = candidate;
        break;
      }
    }

    expect(injectedInput).not.toBeNull();

    const withKokoro = stylizeSpeech(injectedInput, personality, null, { ttsEngine: "kokoro" });
    expect(withKokoro).toBe(injectedInput);
  });
});

describe("speechDirector buildSpeechPacket", () => {
  it("returns a structured packet with speech payload", () => {
    const packet = buildSpeechPacket("We should review the deployment plan.", {
      traits: ["analytical"],
      moodState: { arousal: 0, dominance: 0 },
      expressionStyle: { energy: "medium", sentenceStyle: "balanced", rules: [] },
    });

    expect(packet).toMatchObject({
      speech: "We should review the deployment plan.",
      overlays: [],
      sfx: [],
      gestures: [],
      injectedPhrase: null,
      tts: {
        enabled: true,
        priority: "normal",
        channel: "tts",
      },
    });
  });

  it("keeps speech output parity with stylizeSpeech", () => {
    const text = "Right, we move now, no delays.";
    const personality = {
      traits: ["chaotic"],
      moodState: { arousal: 0.8, dominance: 0.1 },
      expressionStyle: { energy: "very_high", sentenceStyle: "bursty", rules: [] },
    };

    const packet = buildSpeechPacket(text, personality, null, { ttsEngine: "kokoro" });
    const legacy = stylizeSpeech(text, personality, null, { ttsEngine: "kokoro" });

    expect(packet.speech).toBe(legacy);
  });

  it("captures injectedPhrase metadata without appending to speech when appendInjectedPhrase=false", () => {
    const personality = {
      name: "Injector",
      notablePhrases: ["you call that a plan?"],
      moodState: { arousal: 0.2, dominance: 0.1 },
      expressionStyle: { energy: "medium", sentenceStyle: "balanced", rules: [] },
    };

    let packetWithInjection = null;
    for (let index = 0; index < 200; index += 1) {
      const candidate = `seed probe ${index}`;
      const packet = buildSpeechPacket(candidate, personality, null, {
        channel: "tts",
        ttsEngine: "cartesia",
        appendInjectedPhrase: false,
      });

      if (packet.injectedPhrase) {
        packetWithInjection = { candidate, packet };
        break;
      }
    }

    expect(packetWithInjection).not.toBeNull();
    expect(packetWithInjection.packet.injectedPhrase).toBe("you call that a plan?");
    expect(packetWithInjection.packet.speech).toBe(packetWithInjection.candidate);
    expect(packetWithInjection.packet.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "catchphrase",
          text: "you call that a plan?",
          delivery: "overlay",
          spoken: false,
        }),
      ]),
    );
  });

  it("exposes spoken catchphrase event when appendInjectedPhrase=true", () => {
    const personality = {
      name: "Injector",
      notablePhrases: ["you call that a plan?"],
      moodState: { arousal: 0.2, dominance: 0.1 },
      expressionStyle: { energy: "medium", sentenceStyle: "balanced", rules: [] },
    };

    let packetWithInjection = null;
    for (let index = 0; index < 200; index += 1) {
      const candidate = `seed probe ${index}`;
      const packet = buildSpeechPacket(candidate, personality, null, {
        channel: "tts",
        ttsEngine: "cartesia",
        appendInjectedPhrase: true,
      });

      if (packet.injectedPhrase) {
        packetWithInjection = { candidate, packet };
        break;
      }
    }

    expect(packetWithInjection).not.toBeNull();
    expect(packetWithInjection.packet.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "catchphrase",
          text: "you call that a plan?",
          delivery: "spoken",
          spoken: true,
        }),
      ]),
    );
  });

  it("emits voice-tag event for sarcastic personalities", () => {
    const packet = buildSpeechPacket("Yeah, that checks out.", {
      traits: ["sarcastic"],
      behaviorRules: ["dry wit"],
      moodState: { arousal: 0.2, dominance: 0.4 },
      expressionStyle: { energy: "medium", sentenceStyle: "sharp", rules: [] },
    });

    expect(packet.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "voice-tag",
          tag: "dry-wit",
          delivery: "overlay",
        }),
      ]),
    );
  });

  it("includes expressive field with style array and intensity", () => {
    const packet = buildSpeechPacket("We should review the deployment plan.", {
      traits: ["analytical"],
      moodState: { arousal: 0, dominance: 0 },
      expressionStyle: { energy: "medium", sentenceStyle: "balanced", rules: [] },
    });

    expect(packet.expressive).toMatchObject({
      style: expect.any(Array),
      intensity: expect.any(Number),
    });
    expect(packet.expressive.intensity).toBeGreaterThanOrEqual(0);
    expect(packet.expressive.intensity).toBeLessThanOrEqual(1);
  });

  it("produces modified expressive text for chaotic high-arousal profiles", () => {
    const packet = buildSpeechPacket("Right... we move now... no delays!", {
      traits: ["chaotic"],
      moodState: { arousal: 0.8, dominance: 0.1 },
      expressionStyle: { energy: "very_high", sentenceStyle: "bursty", rules: [] },
    });

    // Chaotic signals replace ... pauses with em-dashes in expressive text
    expect(packet.expressive.text).toMatch(/—/);
    // speech must remain unaffected by expressive transforms
    expect(packet.speech).not.toMatch(/—/);
  });

  it("returns null expressive text in precision mode", () => {
    const packet = buildSpeechPacket("Right, we move now.", {
      traits: ["chaotic"],
      moodState: { arousal: 0.8 },
      expressionStyle: { energy: "very_high" },
    }, null, { styleMode: "precision" });

    expect(packet.expressive.text).toBeNull();
  });

  it("returns null expressive text when no transformation applies", () => {
    const packet = buildSpeechPacket("We should review the deployment plan.", {
      traits: ["analytical"],
      moodState: { arousal: 0, dominance: 0 },
      expressionStyle: { energy: "medium", sentenceStyle: "balanced", rules: [] },
    });

    // Neutral profile with no transforms — expressive text stays null
    expect(packet.expressive.text).toBeNull();
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("speechDirector contextual SFX activation", () => {
  it("applies the high-confidence semantic cue only when contextual mode is explicitly enabled", () => {
    vi.stubEnv("VOXIS_SFX_ORCHESTRATOR_MODE", "contextual");
    vi.stubEnv("VOXIS_SFX_CONTEXTUAL_PERSONALITY_IDS", "24");
    const personality = {
      id: 24,
      name: "Dark Ara",
      description: "A sultry, teasing companion.",
      speechStyle: "flirtatious and mischievous",
      traits: ["teasing", "playful"],
      vocalMannerisms: {
        sfxTags: ["low_sultry_laugh"],
        sfxMode: "contextual",
      },
      moodState: { valence: 0.5, arousal: 0.7, dominance: 0.2 },
      expressionStyle: { energy: "medium", sentenceStyle: "balanced", rules: [] },
    };
    const packet = buildSpeechPacket(
      "You are mischievous, darling, and I am amused by this.",
      personality,
      null,
      { channel: "tts", appendInjectedPhrase: false },
    );

    expect(packet.sfxOrchestration).toMatchObject({
      mode: "contextual",
      applied: true,
      selected: { tag: "low_sultry_laugh" },
    });
    expect(packet.speech).toContain("[SFX:low_sultry_laugh]");
    expect(packet.sfx).toEqual([
      expect.objectContaining({ tag: "low_sultry_laugh", position: "inline" }),
    ]);
  });

  it("keeps non-allowlisted personas in shadow mode", () => {
    vi.stubEnv("VOXIS_SFX_ORCHESTRATOR_MODE", "contextual");
    vi.stubEnv("VOXIS_SFX_CONTEXTUAL_PERSONALITY_IDS", "24");
    const packet = buildSpeechPacket(
      "You are mischievous, darling, and I am amused by this.",
      {
        id: 910435, name: "Dark Ara Temp", description: "A sultry, teasing companion.",
        speechStyle: "flirtatious and mischievous", traits: ["teasing", "playful"],
        vocalMannerisms: { sfxTags: ["low_sultry_laugh"], sfxMode: "contextual", sfxFrequency: 0 },
        moodState: { valence: 0.5, arousal: 0.7, dominance: 0.2 },
        expressionStyle: { energy: "medium", sentenceStyle: "balanced", rules: [] },
      },
      null,
      { channel: "tts", appendInjectedPhrase: false },
    );
    expect(packet.sfxOrchestration.mode).toBe("shadow");
    expect(packet.sfxOrchestration.applied).toBe(false);
    expect(packet.speech).not.toContain("[SFX:low_sultry_laugh]");
  });

  it("does not auto-inject contextual cues in precision mode", () => {
    vi.stubEnv("VOXIS_SFX_ORCHESTRATOR_MODE", "contextual");
    vi.stubEnv("VOXIS_SFX_CONTEXTUAL_PERSONALITY_IDS", "24");
    const personality = {
      id: 24,
      name: "Dark Ara",
      description: "A sultry, teasing companion.",
      speechStyle: "flirtatious and mischievous",
      traits: ["teasing", "playful"],
      vocalMannerisms: { sfxTags: ["low_sultry_laugh"], sfxMode: "contextual" },
      moodState: { valence: 0.5, arousal: 0.7, dominance: 0.2 },
      expressionStyle: { energy: "medium", sentenceStyle: "balanced", rules: [] },
    };
    const packet = buildSpeechPacket(
      "You are mischievous, darling, and I am amused by this.",
      personality,
      null,
      { channel: "tts", styleMode: "precision", appendInjectedPhrase: false },
    );

    expect(packet.sfx).toEqual([]);
    expect(packet.sfxOrchestration.applied).toBe(false);
    expect(packet.speech).not.toContain("[SFX:");
  });

  it("suppresses a contextual cue when the same tag is in the recent SFX history", () => {
    vi.stubEnv("VOXIS_SFX_ORCHESTRATOR_MODE", "contextual");
    vi.stubEnv("VOXIS_SFX_CONTEXTUAL_PERSONALITY_IDS", "24");
    const personality = {
      id: 24,
      name: "Dark Ara",
      description: "A sultry, teasing companion.",
      speechStyle: "flirtatious and mischievous",
      traits: ["teasing", "playful"],
      vocalMannerisms: { sfxTags: ["low_sultry_laugh"], sfxMode: "contextual" },
      moodState: { valence: 0.5, arousal: 0.7, dominance: 0.2 },
      expressionStyle: { energy: "medium", sentenceStyle: "balanced", rules: [] },
    };
    const packet = buildSpeechPacket(
      "You are mischievous, darling, and I am amused by this.",
      personality,
      null,
      { channel: "tts", appendInjectedPhrase: false, recentSfxTags: ["low_sultry_laugh"] },
    );

    expect(packet.sfxOrchestration.selected).toBeNull();
    expect(packet.sfxOrchestration.applied).toBe(false);
    expect(packet.sfx).toEqual([]);
    expect(packet.speech).not.toContain("[SFX:");
  });
});
