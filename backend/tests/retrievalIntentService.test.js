import { describe, expect, it } from "vitest";
import { shouldRetrieveVisualMemory } from "../services/retrievalIntentService.js";

describe("visual memory retrieval intent", () => {
  it("retrieves observations for image and appearance questions", () => {
    expect(shouldRetrieveVisualMemory("What was I wearing in that photo?")).toBe(true);
    expect(shouldRetrieveVisualMemory("What color was the car I showed you?")).toBe(true);
  });

  it("skips unrelated queries but always retrieves for a turn with attached frames", () => {
    expect(shouldRetrieveVisualMemory("Can you explain photosynthesis?")).toBe(false);
    expect(shouldRetrieveVisualMemory("Tell me a story", { hasVisionFrames: true })).toBe(true);
  });
});
