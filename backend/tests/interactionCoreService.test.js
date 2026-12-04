import { describe, expect, it, vi } from "vitest";
import {
  buildInteractionCoreContext,
  buildInteractionCorePromptSection,
  getInteractionRealityOverlayEnabled,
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
      grounding: "Ambient visual context (machine-generated, possibly stale): A mug is beside the keyboard.",
      interactionPolicy: { allowVisionQuestion: true, maxCharacterTheatricality: 1 },
    });
    expect(context.constraints).toContain("Keep fictional scene content distinct from claims about the real world.");
    expect(buildInteractionCorePromptSection(context)).toContain("Private ambient context");
  });

  it("defaults to revisable mixed mode with explicit real-human constraints", () => {
    const context = buildInteractionCoreContext({ message: "What do you think?" });
    expect(context.mode).toBe("mixed");
    expect(context.constraints).toContain("Treat the user as a real person, never as a non-player character.");
    expect(buildInteractionCorePromptSection(context)).toContain("revise it as the conversation changes");
    expect(buildInteractionCoreContext({ requestedMode: "scene" }).mode).toBe("scene");
    expect(buildInteractionCoreContext({ message: "real talk" }).mode).toBe("genuine");
  });

  it("applies explicit interaction-mode corrections for this reply without treating them as persistent", () => {
    const genuine = buildInteractionCoreContext({ message: "Out of character, answer normally." });
    expect(genuine.mode).toBe("genuine");
    expect(genuine.constraints[0]).toContain("explicitly corrected the interaction mode");
    expect(genuine.constraints[0]).toContain("do not treat this as a stored preference");

    const scene = buildInteractionCoreContext({ message: "Please stay in character." });
    expect(scene.mode).toBe("scene");
    expect(scene.constraints[0]).toContain("Follow the corrected mode now");

    const mixed = buildInteractionCoreContext({ message: "Less roleplay, but keep some character." });
    expect(mixed.mode).toBe("mixed");
    expect(mixed.constraints[0]).toContain("explicitly corrected the interaction mode");
  });

  it("lets a valid per-turn mode request override conflicting message cues", () => {
    const context = buildInteractionCoreContext({
      message: "Stay in character.",
      requestedMode: "genuine",
    });
    expect(context.mode).toBe("genuine");
    expect(context.constraints[0]).toContain("explicitly corrected the interaction mode");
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
    expect(section).toContain("a lens on reality; address the actual person and situation directly");
    expect(section).toContain("without defaulting to careful, clinical, or therapeutic phrasing");
    expect(section).toContain("not a character from the persona's original story or realm");
    expect(section).toContain("NPC, sidekick or stand-in");
    expect(section).toContain("do not recite observations or analyze the user's body or mental state");
  });

  it("can omit the explicit reality overlay while retaining factual and vision constraints", () => {
    const context = buildInteractionCoreContext({
      requestedMode: "mixed",
      realityOverlayEnabled: false,
    });
    const section = buildInteractionCorePromptSection(context);

    expect(context.interactionPolicy.realityOverlayEnabled).toBe(false);
    expect(section).not.toContain("user is always real");
    expect(section).not.toContain("Treat the user as a real person");
    expect(section).not.toContain("a lens on reality");
    expect(section).toContain("Do not invent real-world facts");
    expect(section).toContain("Keep visual observations in the background");
  });

  it("keeps the reality overlay enabled in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VOXIS_EXPERIMENT_REALITY_OVERLAY", "off");
    try {
      expect(getInteractionRealityOverlayEnabled()).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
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
