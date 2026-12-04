import { describe, expect, it } from "vitest";
import { createCanonicalResponse } from "../types/canonicalResponseContract.js";
import {
  adaptTextCanonicalResponseToSseDone,
  adaptTextCanonicalResponseToSseError,
  adaptTextCanonicalResponseToSseFinal,
  createTextCanonicalResponse,
  createTextErrorCanonicalResponse,
} from "../types/canonicalTextResponseAdapter.js";
import {
  adaptVoiceCanonicalResponseToNdjsonTerminal,
  addVoiceAudioSegment,
  addVoiceSfxEvent,
  addVoiceTextSegment,
  createVoiceCanonicalTerminalResponse,
} from "../types/canonicalVoiceResponseAdapter.js";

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

  it("adapts a normal text response into the existing SSE final payload", () => {
    const canonical = createTextCanonicalResponse({
      turnId: "turn-text-adapter-001",
      content: "A direct answer.",
      displayReply: "A direct answer.",
      isPerformanceOutput: false,
    });
    const legacy = { reply: "A direct answer.", isAI: true };

    expect(canonical).toMatchObject({
      turnId: "turn-text-adapter-001",
      channel: "text",
      content: "A direct answer.",
      generationStatus: "completed",
      deliveryStatus: "completed",
    });
    expect(canonical.textSegments).toEqual([
      expect.objectContaining({ index: 0, text: "A direct answer." }),
    ]);
    expect(canonical.audioSegments).toHaveLength(0);

    const finalPayload = adaptTextCanonicalResponseToSseFinal(canonical, legacy);
    expect(finalPayload).toEqual({
      reply: "A direct answer.",
      isAI: true,
      response: canonical,
    });
    expect(adaptTextCanonicalResponseToSseDone()).toEqual({ ok: true });
  });

  it("adapts text error/cancellation contracts without changing the SSE error shape", () => {
    const failed = createTextErrorCanonicalResponse({
      turnId: "turn-text-error-001",
      status: "failed",
      reason: "Provider unavailable",
    });
    const cancelled = createTextErrorCanonicalResponse({
      turnId: "turn-text-cancel-001",
      status: "cancelled",
      reason: "Client disconnected",
    });

    expect(failed).toMatchObject({
      turnId: "turn-text-error-001",
      channel: "text",
      generationStatus: "failed",
      deliveryStatus: "failed",
    });
    expect(cancelled.generationStatus).toBe("cancelled");
    expect(cancelled.deliveryStatus).toBe("cancelled");
    expect(adaptTextCanonicalResponseToSseError(new Error("Provider unavailable")))
      .toEqual({ error: "Provider unavailable" });
  });

  it("adapts a normal voice response into an NDJSON terminal payload", () => {
    const textSegments = [];
    const audioSegments = [];
    const sfxTimeline = [];
    addVoiceTextSegment(textSegments, { index: 0, segmentId: "turn-voice-adapter-001:s0", text: "A spoken answer." });
    addVoiceAudioSegment(audioSegments, { index: 0, segmentId: "turn-voice-adapter-001:s0", contentType: "audio/wav", byteLength: 46, delivered: true, acknowledged: false });
    addVoiceSfxEvent(sfxTimeline, { offsetMs: 100, tag: "gasp" });

    const canonical = createVoiceCanonicalTerminalResponse({
      turnId: "turn-voice-adapter-001",
      event: "turn_complete",
      payload: { text: "A spoken answer.", segmentCount: 1 },
      textSegments,
      audioSegments,
      sfxTimeline,
      deliveredSegments: 1,
    });

    expect(canonical).toMatchObject({
      turnId: "turn-voice-adapter-001",
      channel: "voice",
      content: "A spoken answer.",
      generationStatus: "completed",
      deliveryStatus: "partially_delivered",
    });
    expect(canonical.textSegments).toHaveLength(1);
    expect(canonical.audioSegments).toHaveLength(1);
    expect(canonical.sfxTimeline).toEqual([expect.objectContaining({ offsetMs: 100, tag: "gasp" })]);

    expect(adaptVoiceCanonicalResponseToNdjsonTerminal(
      { text: "A spoken answer.", segmentCount: 1 },
      canonical,
    )).toEqual({
      text: "A spoken answer.",
      segmentCount: 1,
      response: canonical,
    });
  });

  it("adapts interrupted partial voice generation separately from delivery", () => {
    const textSegments = [{ index: 0, segmentId: "turn-voice-partial-001:s0", text: "Partial draft" }];
    const audioSegments = [{ index: 0, segmentId: "turn-voice-partial-001:s0", contentType: "audio/wav", byteLength: 46, delivered: true, acknowledged: false }];

    const canonical = createVoiceCanonicalTerminalResponse({
      turnId: "turn-voice-partial-001",
      event: "cancelled",
      payload: { reason: "interrupted", deliveredSegments: 1 },
      textSegments,
      audioSegments,
      sfxTimeline: [],
      deliveredSegments: 1,
      generatedText: "Partial draft",
    });

    expect(canonical.generationStatus).toBe("cancelled");
    expect(canonical.deliveryStatus).toBe("interrupted");
    expect(canonical.channelMetadata).toMatchObject({
      reason: "interrupted",
      acknowledgedIndexes: [],
      deliveredSegments: 1,
    });
  });

  it("rejects invalid turn identity and lifecycle states", () => {
    expect(() => createCanonicalResponse({ channel: "text" })).toThrow(/turnId/);
    expect(() => createCanonicalResponse({ turnId: "x", channel: "sms" })).toThrow(/channel identity/);
    expect(() => createCanonicalResponse({ turnId: "x", channel: "text", generationStatus: "unknown" })).toThrow(/generation state/);
  });
});
