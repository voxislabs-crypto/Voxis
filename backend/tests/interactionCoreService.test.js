import { describe, expect, it } from "vitest";
import {
  buildInteractionCoreContext,
  buildInteractionCorePromptSection,
} from "../services/interactionCoreService.js";

describe("interaction core", () => {
  it("uses soft scene cues and carries relevant vision as uncertain grounding", () => {
    const context = buildInteractionCoreContext({
      message: "Let's roleplay in this scene.",
      visionObservations: [{
        record: { sceneSummary: "A mug is beside the keyboard." },
      }],
      allowVisionQuestion: true,
    });

    expect(context).toMatchObject({
      mode: "scene",
      grounding: "Recent visual evidence (machine-generated, possibly stale): A mug is beside the keyboard.",
      interactionPolicy: { allowVisionQuestion: true, maxCharacterTheatricality: 1 },
    });
    expect(context.constraints).toContain("Keep fictional scene content distinct from claims about the real world.");
  });

  it("defaults to genuine mode with explicit real-human constraints", () => {
    const context = buildInteractionCoreContext({ message: "What do you think?" });
    expect(context.mode).toBe("genuine");
    expect(context.constraints).toContain("Treat the user as a real person, never as a non-player character.");
    expect(buildInteractionCorePromptSection(context)).toContain("== INTERACTION CORE ==");
  });
});
