import { describe, expect, it } from "vitest";
import { normalizeInterruptionRate } from "../services/personalityFieldNormalization.js";

describe("persona field normalization", () => {
  it("preserves an explicitly configured zero interruption rate", () => {
    expect(normalizeInterruptionRate(0)).toBe(0);
    expect(normalizeInterruptionRate("0")).toBe(0);
  });

  it("uses the documented default only for missing or invalid interruption rates", () => {
    expect(normalizeInterruptionRate(undefined)).toBe(0.3);
    expect(normalizeInterruptionRate(null)).toBe(0.3);
    expect(normalizeInterruptionRate("")).toBe(0.3);
    expect(normalizeInterruptionRate("not-a-number")).toBe(0.3);
  });
});
