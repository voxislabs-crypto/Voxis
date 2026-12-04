import { describe, expect, it } from "vitest";

import {
  DEFAULT_TEMPORAL_AWARENESS_CONFIG,
  buildTemporalContext,
  buildTemporalConsideration,
} from "../services/temporalAwareness.js";

function utcAt(hour, minute = 0) {
  return Date.parse(`2026-01-01T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`);
}

describe("Temporal Awareness", () => {
  it("classifies all default day-period boundaries in the configured timezone", () => {
    const cases = [
      [0, "overnight"],
      [4, "early_morning"],
      [7, "morning"],
      [11, "late_morning"],
      [12, "noon"],
      [13, "afternoon"],
      [17, "evening"],
      [21, "night"],
    ];

    for (const [hour, expectedPeriod] of cases) {
      const context = buildTemporalContext({ nowMs: utcAt(hour), timeZone: "UTC" });
      expect(context.period).toBe(expectedPeriod);
    }
  });

  it("resolves local clock, weekday, and soft considerations across timezone boundaries", () => {
    const context = buildTemporalContext({
      nowMs: Date.parse("2026-01-02T03:34:00.000Z"),
      timeZone: "America/New_York",
    });

    expect(context).toMatchObject({
      timestamp: "2026-01-02T03:34:00.000Z",
      timeZone: "America/New_York",
      localTime: "22:34",
      dayOfWeek: "Thursday",
      period: "night",
      dayPhase: "winding_down",
    });
    expect(context.considerations.acknowledgeTime).toBe(true);
    expect(context.considerations.energyBias).toBeLessThan(0);
    expect(context).not.toHaveProperty("userAvailable");
  });

  it("uses configured boundaries instead of universal fixed periods", () => {
    const config = structuredClone(DEFAULT_TEMPORAL_AWARENESS_CONFIG);
    config.periods = config.periods.map((period) => (
      period.key === "early_morning" ? { ...period, startMinute: 300 } : period
    ));

    expect(buildTemporalContext({ nowMs: utcAt(4, 59), timeZone: "UTC", config }).period)
      .toBe("overnight");
    expect(buildTemporalContext({ nowMs: utcAt(5), timeZone: "UTC", config }).period)
      .toBe("early_morning");
  });

  it("uses timezone rules for daylight-saving transitions", () => {
    const context = buildTemporalContext({
      nowMs: Date.parse("2026-03-08T07:30:00.000Z"),
      timeZone: "America/New_York",
    });
    expect(context.localTime).toBe("03:30");
    expect(context.period).toBe("overnight");
  });

  it("falls back safely when the requested timezone is invalid", () => {
    const context = buildTemporalContext({
      nowMs: utcAt(12),
      timeZone: "Not/A-Timezone",
      config: { ...DEFAULT_TEMPORAL_AWARENESS_CONFIG, fallbackTimeZone: "UTC" },
    });
    expect(context.timeZone).toBe("UTC");
    expect(context.period).toBe("noon");
  });

  it("formats time as optional considerations without making availability assumptions", () => {
    const context = buildTemporalContext({
      nowMs: Date.parse("2026-01-02T03:34:00.000Z"),
      timeZone: "America/New_York",
    });
    const consideration = buildTemporalConsideration(context);

    expect(consideration).toContain("Local time: 22:34 (Night) on Thursday.");
    expect(consideration).toContain("might");
    expect(consideration).toContain("Time is context, not an instruction.");
    expect(consideration).toContain("Do not assume the user is asleep, working, available");
    expect(consideration).not.toContain("energyBias");
    expect(consideration).not.toContain("0.15");
  });
});