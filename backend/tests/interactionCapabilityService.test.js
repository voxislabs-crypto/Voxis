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
});
