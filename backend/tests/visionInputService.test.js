import { describe, expect, it } from "vitest";

import {
  buildVisionPerceptionUserPrompt,
  buildVisionUserContent,
  VISION_PERCEPTION_SYSTEM_PROMPT,
  validateVisionFrames,
} from "../services/visionInputService.js";

describe("visionInputService", () => {
  it("builds the perception-only system and user payload contract", () => {
    expect(VISION_PERCEPTION_SYSTEM_PROMPT).toContain("Your only job is to observe");
    expect(VISION_PERCEPTION_SYSTEM_PROMPT).toContain("Never use \"user_confirmed\"");
    expect(VISION_PERCEPTION_SYSTEM_PROMPT).toContain("Output only valid JSON");

    const prompt = buildVisionPerceptionUserPrompt({
      currentTopics: "desk setup",
      openLoopHints: "replacement mouse",
    });
    expect(prompt).toContain("- currentTopics: desk setup");
    expect(prompt).toContain("- openLoopHints: replacement mouse");
    expect(prompt).toContain('"sourceType": "vision"');
    expect(prompt).toContain('"changeType": "new"');
    expect(prompt).toContain('"embedding": null');
  });

  it("accepts a bounded JPEG data URL and builds multimodal chat content", () => {
    const frame = "data:image/jpeg;base64,AAAA";

    expect(validateVisionFrames([frame])).toEqual({ frames: [frame], error: null });
    expect(buildVisionUserContent("What do you see?", [frame])).toEqual([
      { type: "text", text: "What do you see?" },
      { type: "image_url", image_url: { url: frame } },
    ]);
  });

  it("passes only locally validated self-match coordinates alongside the image", () => {
    const frame = {
      dataUrl: "data:image/jpeg;base64,AAAA",
      localIdentity: {
        subject: "self",
        matchedBox: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
        faceCount: 2,
        otherFaceCount: 1,
      },
    };

    expect(validateVisionFrames([frame])).toEqual({ frames: [frame], error: null });
    expect(buildVisionUserContent("What do you see?", [frame])).toEqual([
      { type: "text", text: "What do you see?" },
      {
        type: "text",
        text: "Local on-device match: the enrolled user is inside the face box x=0.100, y=0.200, width=0.300, height=0.400. Other visible people, if any, are not identified.",
      },
      { type: "image_url", image_url: { url: frame.dataUrl } },
    ]);
  });

  it("rejects malformed or out-of-frame identity metadata instead of trusting labels", () => {
    const base = { dataUrl: "data:image/jpeg;base64,AAAA" };
    expect(validateVisionFrames([{
      ...base,
      localIdentity: { subject: "my boss", matchedBox: { x: 0, y: 0, width: 1, height: 1 } },
    }]).error).toContain("identity metadata");
    expect(validateVisionFrames([{
      ...base,
      localIdentity: {
        subject: "self",
        matchedBox: { x: -0.1, y: 0, width: 0.4, height: 0.4 },
        faceCount: 1,
        otherFaceCount: 0,
      },
    }]).error).toContain("identity metadata");
  });

  it("rejects non-JPEG data, too many frames, and oversized payloads", () => {
    expect(validateVisionFrames(["data:image/png;base64,AAAA"]).error).toContain("JPEG");
    expect(validateVisionFrames(Array(4).fill("data:image/jpeg;base64,AAAA")).error).toContain("no more than");

    const oversizedFrame = `data:image/jpeg;base64,${"A".repeat(4 * Math.ceil((450 * 1024 + 1) / 3))}`;
    expect(validateVisionFrames([oversizedFrame]).error).toContain("450 KB");
  });

  it("preserves text-only chat content when no frames are attached", () => {
    expect(buildVisionUserContent("Hello", [])).toBe("Hello");
  });

  it("treats undefined and empty input as no frames", () => {
    expect(validateVisionFrames(undefined)).toEqual({ frames: [], error: null });
    expect(validateVisionFrames([])).toEqual({ frames: [], error: null });
  });

  it("rejects frames whose base64 length is not a multiple of 4", () => {
    expect(validateVisionFrames(["data:image/jpeg;base64,AAA"]).error).toContain("JPEG");
  });

  it("rejects combined frames that exceed the 1 MB total limit", () => {
    const chunk = "A".repeat(4 * Math.ceil((400 * 1024) / 3));
    const bigFrame = `data:image/jpeg;base64,${chunk}`;
    const result = validateVisionFrames([bigFrame, bigFrame, bigFrame]);
    expect(result.error).toContain("1 MB");
  });
});
