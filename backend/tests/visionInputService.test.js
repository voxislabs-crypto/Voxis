import { describe, expect, it } from "vitest";

import {
  buildVisionUserContent,
  validateVisionFrames,
} from "../services/visionInputService.js";

describe("visionInputService", () => {
  it("accepts a bounded JPEG data URL and builds multimodal chat content", () => {
    const frame = "data:image/jpeg;base64,AAAA";

    expect(validateVisionFrames([frame])).toEqual({ frames: [frame], error: null });
    expect(buildVisionUserContent("What do you see?", [frame])).toEqual([
      { type: "text", text: "What do you see?" },
      { type: "image_url", image_url: { url: frame } },
    ]);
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
