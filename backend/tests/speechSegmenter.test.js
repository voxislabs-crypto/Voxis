import { describe, expect, it } from "vitest";

import { createSpeechSegmenter } from "../services/speechSegmenter.js";

function speak(parts) {
  const segmenter = createSpeechSegmenter();
  const ready = [];
  for (const part of parts) {
    ready.push(...segmenter.push(part));
  }
  ready.push(...segmenter.flush());
  return ready;
}

describe("speech segmenter", () => {
  it("splits on sentence boundaries and keeps the trailing fragment until flush", () => {
    const segmenter = createSpeechSegmenter();
    expect(segmenter.push("Hello there. How are ")).toEqual(["Hello there."]);
    expect(segmenter.pending()).toContain("How are");
    expect(segmenter.flush()).toEqual(["How are"]);
  });

  it("does not split abbreviations, initials, or decimals", () => {
    expect(speak(["Dr. Smith went home. He rested."])).toEqual([
      "Dr. Smith went home.",
      "He rested.",
    ]);
    expect(speak(["Meet Mr. and Mrs. Park. Then we left."])).toEqual([
      "Meet Mr. and Mrs. Park.",
      "Then we left.",
    ]);
    expect(speak(["J. R. R. Tolkien wrote it. Next."])).toEqual([
      "J. R. R. Tolkien wrote it.",
      "Next.",
    ]);
    expect(speak(["U.S. policy shifted. Next."])).toEqual([
      "U.S. policy shifted.",
      "Next.",
    ]);
    expect(speak(["3.14 is pi. Yes."])).toEqual(["3.14 is pi.", "Yes."]);
    expect(speak(["See e.g. this note. Done."])).toEqual(["See e.g. this note.", "Done."]);
  });

  it("flushes a short reply that never grew a following space", () => {
    expect(speak(["Sure."])).toEqual(["Sure."]);
    expect(speak(["Wait... okay."])).toEqual(["Wait...", "okay."]);
  });

  it("keeps a conversational No as its own sentence", () => {
    expect(speak(["No. I won't."])).toEqual(["No.", "I won't."]);
  });

  it("splits a long run-on instead of waiting for punctuation that never arrives", () => {
    const sentence = `${"alpha ".repeat(80)}end`;
    const parts = speak([sentence]);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join(" ").replace(/\s+/g, " ").trim()).toContain("alpha");
    expect(parts.every((part) => part.length <= 320)).toBe(true);
  });

  it("does not emit empty or punctuation-only fragments", () => {
    expect(speak(["... ", "   "])).toEqual([]);
    expect(speak(["Hi! There."])).toEqual(["Hi!", "There."]);
  });
});
