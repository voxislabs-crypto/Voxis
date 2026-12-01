import { describe, expect, it } from "vitest";

import { buildPersonaPromptPackage } from "../services/llmService.js";

const TURN_LINE = "Let the current conversational turn determine how much of the persona's speech style, quirks, and spontaneous emotional color is expressed.";
const RECOGNIZABLE_LINE = "Keep the persona recognizable; do not flatten its voice into a polite neutral helper tone.";
const REGISTER_LINE = "Match the emotional register the current mood and the user's request actually call for. Default to a natural, in-character tone when neither demands heightened expression. Do not force spontaneous emotional color on every turn.";

function promptFor(personality) {
  return buildPersonaPromptPackage({
    id: 1,
    name: personality.name,
    description: personality.description,
    traits: personality.traits || [],
    behaviorRules: [],
    quirks: personality.quirks || [],
    speechStyle: personality.speechStyle || "",
    notablePhrases: [],
    creativeContext: "default",
    narrativeMode: false,
  }, [], "hello").prompt;
}

function guardrails(prompt) {
  const start = prompt.indexOf("== VOICE GUARDRAILS ==");
  const end = prompt.indexOf("== BIG FIVE REGISTER ==");
  return prompt.slice(start, end === -1 ? undefined : end);
}

describe("voice guardrails", () => {
  it("matches register for expressive voices and lets the turn set expression for ordinary voices", () => {
    const expressive = guardrails(promptFor({
      name: "Zoe",
      description: "A chaotic companion.",
      traits: ["playful"],
      speechStyle: "chaotic and quirky",
    }));
    const ordinary = guardrails(promptFor({
      name: "Rick",
      description: "A scientist with a rough edge.",
      traits: ["brilliant"],
      speechStyle: "clipped and irritated",
    }));

    expect(expressive).toContain(RECOGNIZABLE_LINE);
    expect(expressive).toContain(REGISTER_LINE);
    expect(expressive).not.toContain(TURN_LINE);
    expect(expressive).not.toContain("visible in every turn");
    expect(expressive).not.toContain("on every reply");
    expect(expressive).toContain("Bias toward short-to-medium lines");
    expect(expressive).toContain("When confronted or dismissed, push back with personality");

    expect(ordinary).toContain(RECOGNIZABLE_LINE);
    expect(ordinary).toContain(TURN_LINE);
    expect(ordinary).not.toContain(REGISTER_LINE);
    expect(ordinary).not.toContain("visible in every turn");
    expect(ordinary).not.toContain("on every reply");
    expect(ordinary).not.toContain("Bias toward short-to-medium lines");
  });

  it("leaves the formal voice path unchanged", () => {
    const formal = guardrails(promptFor({
      name: "Archivist",
      description: "A formal scholar.",
      traits: ["clinical"],
      speechStyle: "formal and measured",
    }));

    expect(formal).toContain("Maintain a composed voice, but stay conversational and character-first");
    expect(formal).not.toContain(TURN_LINE);
    expect(formal).not.toContain(REGISTER_LINE);
    expect(formal).not.toContain("visible in every turn");
    expect(formal).toContain("Do not self-erase your persona");
  });
});
