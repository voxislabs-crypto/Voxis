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

  it("defaults to revisable mixed mode with explicit real-human constraints", () => {
    const context = buildInteractionCoreContext({ message: "What do you think?" });
    expect(context.mode).toBe("mixed");
    expect(context.constraints).toContain("Treat the user as a real person, never as a non-player character.");
    expect(buildInteractionCorePromptSection(context)).toContain("revise it as the conversation changes");
    expect(buildInteractionCoreContext({ requestedMode: "scene" }).mode).toBe("scene");
    expect(buildInteractionCoreContext({ message: "real talk" }).mode).toBe("genuine");
  });

  it("includes interruption grounding only when reconciliation is enabled", () => {
    const interruptionContext = "[Interrupted turn]\nOnly delivered: \"Hello.\"";
    const disabled = buildInteractionCoreContext({ interruptionContext });
    expect(buildInteractionCorePromptSection(disabled)).not.toContain("[Interrupted turn]");
    const enabled = buildInteractionCoreContext({ allowInterruptReconcile: true, interruptionContext });
    const section = buildInteractionCorePromptSection(enabled);
    expect(enabled.interactionPolicy.allowInterruptReconcile).toBe(true);
    expect(section).toContain("interrupt reconciliation allowed yes");
    expect(section).toContain("do not assume an interrupted reply was fully delivered");
    expect(section).toContain(interruptionContext);
    expect(section).toContain("Voxis is the platform you run on");
    expect(section).toContain("'boxes' may be a mistranscription");
    expect(section).toContain("prefer recent conversation for current status");
  });

  it.each(["genuine", "mixed"])("treats the persona frame as a lens in %s mode", (mode) => {
    const context = buildInteractionCoreContext({ requestedMode: mode });
    const section = buildInteractionCorePromptSection(context);
    expect(context.interactionPolicy).toMatchObject({
      personaFrameOverlaysReality: true,
      userIsAlwaysReal: true,
    });
    expect(section).toContain("a lens on reality; address the actual person and situation");
    expect(section).toContain("not a character from the persona's original story or realm");
    expect(section).toContain("NPC, sidekick or stand-in");
  });

  it("allows invited scene roles without assigning the user a written character", () => {
    const context = buildInteractionCoreContext({ requestedMode: "scene" });
    const section = buildInteractionCorePromptSection(context);
    expect(context.interactionPolicy.userIsAlwaysReal).toBe(true);
    expect(section).toContain("user is a real participant, not a written character");
    expect(section).toContain("only as explicitly invited");
    expect(section).not.toContain("never as a non-player character");
  });
});
