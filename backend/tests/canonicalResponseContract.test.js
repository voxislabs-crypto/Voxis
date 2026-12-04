import { describe, expect, it } from "vitest";
import { createCanonicalResponse } from "../types/canonicalResponseContract.js";

describe("canonical response contract", () => {
  it("normalizes a completed text response", () => {
    const response = createCanonicalResponse({
      turnId: "turn-text-001",
      channel: "text",
      content: "  A direct answer.  ",
      textSegments: [{ index: 0, text: "A direct answer." }],
      sfxTimeline: [],
      generationStatus: "completed",
      deliveryStatus: "completed",
      channelMetadata: { sseEvent: "final" },
    });

    expect(response).toMatchObject({
      turnId: "turn-text-001",
      channel: "text",
      content: "A direct answer.",
      generationStatus: "completed",
      deliveryStatus: "completed",
    });
    expect(response.textSegments).toHaveLength(1);
    expect(response.audioSegments).toHaveLength(0);
    expect(response.sfxTimeline).toHaveLength(0);
    expect(Object.isFrozen(response)).toBe(true);
  });

  it("normalizes a completed voice response with audio and SFX metadata", () => {
    const response = createCanonicalResponse({
      turnId: "turn-voice-001",
      channel: "voice",
      content: "A spoken answer.",
      textSegments: [{ index: 0, segmentId: "turn-voice-001:s0", text: "A spoken answer." }],
      audioSegments: [{ index: 0, segmentId: "turn-voice-001:s0", byteLength: 44, contentType: "audio/wav", delivered: true }],
      sfxTimeline: [{ offsetMs: 120, tag: "gasp" }],
      generationStatus: "completed",
      deliveryStatus: "partially_delivered",
      channelMetadata: { acknowledgedIndexes: [0] },
    });

    expect(response.audioSegments).toHaveLength(1);
    expect(response.sfxTimeline).toEqual([expect.objectContaining({ offsetMs: 120, tag: "gasp" })]);
    expect(response.channelMetadata.acknowledgedIndexes).toEqual([0]);
  });

  it("keeps interrupted voice generation and delivery states separate", () => {
    const response = createCanonicalResponse({
      turnId: "turn-voice-002",
      channel: "voice",
      content: "Partial draft",
      textSegments: [{ index: 0, text: "Partial draft" }],
      audioSegments: [{ index: 0, delivered: true, acknowledged: false }],
      generationStatus: "cancelled",
      deliveryStatus: "interrupted",
      channelMetadata: { reason: "interrupted", acknowledgedIndexes: [], deliveredSegments: 1 },
    });

    expect(response.generationStatus).toBe("cancelled");
    expect(response.deliveryStatus).toBe("interrupted");
    expect(response.channelMetadata.reason).toBe("interrupted");
  });

  it("rejects invalid turn identity and lifecycle states", () => {
    expect(() => createCanonicalResponse({ channel: "text" })).toThrow(/turnId/);
    expect(() => createCanonicalResponse({ turnId: "x", channel: "sms" })).toThrow(/channel identity/);
    expect(() => createCanonicalResponse({ turnId: "x", channel: "text", generationStatus: "unknown" })).toThrow(/generation state/);
  });
});
