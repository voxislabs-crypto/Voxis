import { describe, expect, it } from "vitest";

import { buildInteractionCapabilityPrompt } from "../services/interactionCapabilityService.js";

describe("buildInteractionCapabilityPrompt", () => {
  it("distinguishes supplied visual context from camera state", () => {
    const withFrames = buildInteractionCapabilityPrompt({ visionFrameCount: 2 });
    expect(withFrames).toContain("2 still images");
    expect(withFrames).toContain("do not claim continuous vision");
    expect(withFrames.toLowerCase()).toContain("infer that the camera is still active");
  });

  it("does not claim visual access when no frames were attached", () => {
    const withoutFrames = buildInteractionCapabilityPrompt();
    expect(withoutFrames).toContain("No webcam images are attached");
    expect(withoutFrames).toContain("Do not claim to see the user");
    expect(withoutFrames.toLowerCase()).toContain("infer whether a camera is active");
  });

  it("declares audio input and output accurately for text chat", () => {
    const prompt = buildInteractionCapabilityPrompt();
    expect(prompt).toContain("Audio input to the language model: not provided.");
    expect(prompt).toContain("Audio output from the language model: text only");
  });

  it("names web search and the local drive as separate capabilities", () => {
    const prompt = buildInteractionCapabilityPrompt();
    expect(prompt).toContain("Web search: available.");
    expect(prompt).toContain("not on the local drive");
    expect(prompt).toContain("Local drive: read-only access to the X: drive.");
    expect(prompt).toContain("That drive is not the public web");
  });

  it("hides web search and the local drive when this turn does not have them", () => {
    const prompt = buildInteractionCapabilityPrompt({ webSearch: false, localDrive: false });
    expect(prompt).toContain("Web search: not available on this turn.");
    expect(prompt).toContain("Local drive: not available on this turn.");
    expect(prompt).not.toContain("Web search: available.");
  });
});
