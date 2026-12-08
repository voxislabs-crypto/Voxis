import { describe, expect, it } from "vitest";

import {
  buildPersonaAffectivePrompt,
  classifyPersonaInquiry,
  interpretPersonaEmotion,
} from "../services/personaEmotionInterpretation.js";
import { moodToPromptFragment } from "../services/moodEngine.js";

const activeMood = {
  valence: 0.55,
  arousal: 0.48,
  dominance: 0.3,
  emotionalState: {
    active: true,
    signal: "praise",
    emotionFamily: "excited delight",
    intensity: 3,
    carryoverTurnsRemaining: 2,
    appraisal: {
      cue: "praise",
      cueStrength: "strong",
      personaRead: "The exchange landed as encouraging",
      continuity: "continuing",
    },
  },
};

describe("persona emotion interpretation", () => {
  it("uses active emotional state before generic VAD labels", () => {
    const result = interpretPersonaEmotion({
      mood: activeMood,
      personality: { name: "Ara" },
    });

    expect(result).toMatchObject({
      personaName: "Ara",
      emotion: "excited delight",
      intensityBand: "strong",
      source: "emotional_state",
      active: true,
    });
    expect(result.appraisal).toMatchObject({
      cue: "praise",
      continuity: "continuing",
    });
  });

  it("treats ordinary emotional questions as ordinary conversation", () => {
    expect(classifyPersonaInquiry("Are you happy?")).toBe("ordinary_emotion");
    expect(classifyPersonaInquiry("Do you enjoy talking with me?")).toBe("ordinary_emotion");

    const prompt = buildPersonaAffectivePrompt({
      mood: activeMood,
      personality: { name: "Ara" },
      message: "Are you happy?",
    });

    expect(prompt).toContain("ordinary emotional conversation");
    expect(prompt).toContain("do not add a disclaimer about being an AI");
    expect(prompt).not.toContain("explicitly asking about your nature or subjective experience");
  });

  it("only invokes the ontological boundary for explicit nature or subjective-experience questions", () => {
    expect(classifyPersonaInquiry("Do you literally experience happiness?")).toBe("ontological");
    expect(classifyPersonaInquiry("Are you conscious?")).toBe("ontological");
    expect(classifyPersonaInquiry("Are you an AI?")).toBe("ontological");
    expect(classifyPersonaInquiry("Are you human?")).toBe("ontological");
    expect(classifyPersonaInquiry("Do you really feel emotions?")).toBe("ontological");

    const prompt = buildPersonaAffectivePrompt({
      mood: activeMood,
      personality: { name: "Ara" },
      message: "Do you literally experience happiness?",
    });

    expect(prompt).toContain("explicitly asking about your nature or subjective experience");
    expect(prompt).toContain("do not claim proven subjective consciousness");
  });

  it("adds the shared interpretation to both text and voice mood fragments without exposing VAD coordinates", () => {
    const fragment = moodToPromptFragment(
      activeMood,
      { valence: 0, arousal: 0, dominance: 0 },
      "implicit",
      { personality: { name: "Ara", values: ["honesty"] }, message: "Are you happy?" },
    );

    expect(fragment).toContain("PERSONA AFFECTIVE INTERPRETATION");
    expect(fragment).toContain("excited delight");
    expect(fragment).toContain("ordinary emotional conversation");
    expect(fragment).not.toContain("V 0.55");
  });

  it("does not manufacture a meaningful affective prompt from a neutral baseline", () => {
    const prompt = buildPersonaAffectivePrompt({
      mood: { valence: 0, arousal: 0, dominance: 0 },
      personality: { name: "Ara" },
    });
    expect(prompt).toBe("");
  });
  it("separates emotional carryover from topic fixation", () => {
    const prompt = buildPersonaAffectivePrompt({
      mood: activeMood,
      personality: { name: "Dark Ara" },
      message: "Tell me something interesting about astronomy.",
    });

    expect(prompt).toContain("Separate emotional continuity from topic continuity");
    expect(prompt).toContain("Reassess relevance on every turn");
    expect(prompt).toContain("When the user changes subjects, follow the new subject");
    expect(prompt).toContain("remaining carryover count is not evidence");
  });
});
