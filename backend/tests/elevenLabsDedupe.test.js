import { afterEach, describe, expect, it } from "vitest";
import {
  ELEVENLABS_DEDUPE_MS,
  claimElevenLabsFlight,
  resetElevenLabsFlightsForTests,
} from "../services/elevenLabsDedupe.js";

describe("ElevenLabs in-flight dedupe", () => {
  afterEach(() => {
    resetElevenLabsFlightsForTests();
  });

  it("cancels the previous request when the same persona speaks again within 200ms", () => {
    const first = claimElevenLabsFlight(23, 1_000);
    const second = claimElevenLabsFlight(23, 1_000 + ELEVENLABS_DEDUPE_MS);
    expect(first.signal.aborted).toBe(true);
    expect(second.cancelledPrevious).toBe(true);
    expect(second.signal.aborted).toBe(false);
    first.release();
    expect(second.signal.aborted).toBe(false);
    second.release();
  });

  it("leaves an older request running once the burst window has passed", () => {
    const first = claimElevenLabsFlight(23, 1_000);
    const second = claimElevenLabsFlight(23, 1_000 + ELEVENLABS_DEDUPE_MS + 1);
    expect(first.signal.aborted).toBe(false);
    expect(second.cancelledPrevious).toBe(false);
    first.release();
    second.release();
  });

  it("does not cancel a different persona", () => {
    const ara = claimElevenLabsFlight(23, 1_000);
    const rick = claimElevenLabsFlight(25, 1_050);
    expect(ara.signal.aborted).toBe(false);
    expect(rick.cancelledPrevious).toBe(false);
    ara.release();
    rick.release();
  });
});
