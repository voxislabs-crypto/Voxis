import { describe, expect, it } from "vitest";

import {
  elapsedDecayFraction,
  elapsedLinearAmount,
  elapsedSecondsSince,
} from "../services/affectClock.js";

describe("affect clock", () => {
  it("measures elapsed seconds and clamps clock reversals", () => {
    const timestamp = "2026-01-01T00:00:00.000Z";
    const start = Date.parse(timestamp);
    expect(elapsedSecondsSince(timestamp, start + 90_000)).toBe(90);
    expect(elapsedSecondsSince(timestamp, start - 90_000)).toBe(0);
    expect(elapsedSecondsSince(null, start, 120)).toBe(120);
  });

  it("catches up from a persisted timestamp after the process has been offline", () => {
    const savedAt = "2026-01-01T22:00:00.000Z";
    const reopenedAt = Date.parse("2026-01-02T06:00:00.000Z");
    expect(elapsedSecondsSince(savedAt, reopenedAt)).toBe(8 * 60 * 60);
  });

  it("composes exponential recovery identically across update frequencies", () => {
    const first = elapsedDecayFraction(0.03, 60, 60);
    const second = elapsedDecayFraction(0.03, 60, 60);
    const combined = elapsedDecayFraction(0.03, 120, 60);
    const splitRemaining = (1 - first) * (1 - second);
    expect(1 - splitRemaining).toBeCloseTo(combined, 12);
  });

  it("prorates linear dynamics by elapsed time", () => {
    const oneInterval = elapsedLinearAmount(0.08, 900, 900);
    const splitIntervals = elapsedLinearAmount(0.08, 450, 900) * 2;
    expect(splitIntervals).toBeCloseTo(oneInterval, 12);
  });
});