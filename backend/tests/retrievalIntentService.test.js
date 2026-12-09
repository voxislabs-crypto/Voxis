import { describe, expect, it } from "vitest";
import { shouldRetrieveLongTermMemory, shouldRetrieveVisualMemory } from "../services/retrievalIntentService.js";

describe("long-term memory retrieval intent", () => {
  it("retrieves for explicit recall, continuity, project, and preference references", () => {
    expect(shouldRetrieveLongTermMemory("Do you remember what we decided last time?")).toBe(true);
    expect(shouldRetrieveLongTermMemory("Let's continue my Voxis project.")).toBe(true);
    expect(shouldRetrieveLongTermMemory("What are my preferences?")).toBe(true);
    expect(shouldRetrieveLongTermMemory("Call me Jordan.")).toBe(true);
  });

  it("skips ordinary informational and casual turns", () => {
    expect(shouldRetrieveLongTermMemory("What is the boiling point of water?")).toBe(false);
    expect(shouldRetrieveLongTermMemory("Tell me a joke.")).toBe(false);
    expect(shouldRetrieveLongTermMemory("How are you doing?")).toBe(false);
  });
});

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
