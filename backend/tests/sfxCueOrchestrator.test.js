import { afterEach, describe, expect, it } from "vitest";
import { evaluateSfxCue } from "../services/sfxCueOrchestrator.js";
import { buildSpeechPacket } from "../services/speechDirector.js";

const ara = {
  name: "Dark Ara",
  description: "A teasing, sultry and flirtatious persona.",
  traits: ["witty"],
  vocalMannerisms: {
    sfxTags: ["low_sultry_laugh", "chuckle"],
    sfxMode: "contextual",
  },
};

describe("SFX cue orchestrator", () => {
  afterEach(() => {
    delete process.env.VOXIS_SFX_ORCHESTRATOR_MODE;
  });

  it("selects a semantically fitting cue at the end of its sentence", () => {
    const result = evaluateSfxCue({
      text: "You are so mischievous, darling, and playful.",
      personality: ara,
      mood: { arousal: 0.6 },
    });

    expect(result.selected).toMatchObject({
      tag: "low_sultry_laugh",
      position: "sentence_end",
    });
    expect(result.selected.score).toBeGreaterThanOrEqual(0.72);
    expect(result.selected.sentence).toBe("You are so mischievous, darling, and playful.");
  });

  it("does not invent a cue when the text has no semantic evidence", () => {
    const result = evaluateSfxCue({
      text: "The deployment finished successfully. The logs are available.",
      personality: ara,
    });

    expect(result.selected).toBeNull();
    expect(result.reason).toBe("no_semantic_match");
  });

  it("never selects a sound outside the persona allowlist", () => {
    const result = evaluateSfxCue({
      text: "That was hilarious, a ridiculous joke, and well played.",
      personality: {
        ...ara,
        vocalMannerisms: { sfxTags: ["low_sultry_laugh"], sfxMode: "contextual" },
      },
    });

    expect(result.candidates.every((candidate) => candidate.tag === "low_sultry_laugh")).toBe(true);
  });

  it("applies a cooldown penalty to a recently used cue", () => {
    const input = {
      text: "You are so mischievous, darling, and playful.",
      personality: ara,
      mood: { arousal: 0.6 },
    };
    const fresh = evaluateSfxCue(input);
    const cooled = evaluateSfxCue({ ...input, recentSfxTags: ["low_sultry_laugh"] });

    expect(fresh.selected?.tag).toBe("low_sultry_laugh");
    expect(cooled.selected).toBeNull();
    expect(cooled.candidates[0].cooldownPenalty).toBe(0.28);
  });

  it("only considers Rick's burp cue when intoxication context is explicit", () => {
    const result = evaluateSfxCue({
      text: "Rick is buzzed after too much to drink.",
      personality: {
        name: "Rick Sanchez",
        vocalMannerisms: { sfxTags: ["burp"], sfxMode: "contextual" },
      },
    });

    expect(result.selected?.tag).toBe("burp");
    expect(result.selected?.position).toBe("sentence_end");
  });

  it("does not compete with an explicit model-authored cue", () => {
    const result = evaluateSfxCue({
      text: "You are so mischievous, darling. [SFX:low_sultry_laugh]",
      personality: ara,
      mood: { arousal: 0.6 },
    });

    expect(result.selected).toBeNull();
    expect(result.reason).toBe("explicit_cue_present");
  });

  it("records shadow decisions without changing contextual live playback", () => {
    const packet = buildSpeechPacket(
      "You are so mischievous, darling, and playful.",
      ara,
      { arousal: 0.6, valence: 0.4 },
      { styleMode: "performance", channel: "tts", ttsEngine: "fish", appendInjectedPhrase: false },
    );

    expect(packet.sfxOrchestration.mode).toBe("shadow");
    expect(packet.sfxOrchestration.applied).toBe(false);
    expect(packet.sfxOrchestration.selected?.tag).toBe("low_sultry_laugh");
    expect(packet.sfx).toEqual([]);
    expect(packet.speech).not.toContain("[SFX:");
  });
});
