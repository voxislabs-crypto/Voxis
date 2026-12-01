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
});
