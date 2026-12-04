import { describe, expect, it } from "vitest";
import {
  createDeliveryCoordinator,
  resolveDeliveryLifecycle,
  transitionDeliveryCoordinator,
} from "../services/deliveryCoordinator.js";
import {
  adaptTextCanonicalResponseToSseDone,
  adaptTextCanonicalResponseToSseFinal,
  createTextCanonicalResponse,
  createTextErrorCanonicalResponse,
} from "../types/canonicalTextResponseAdapter.js";
import {
  adaptVoiceCanonicalResponseToNdjsonTerminal,
  createVoiceCanonicalTerminalResponse,
} from "../types/canonicalVoiceResponseAdapter.js";

describe("delivery coordinator", () => {
  it("starts pending and resolves normal text delivery complete", () => {
    const initial = createDeliveryCoordinator();
    expect(initial).toEqual({ generationStatus: "generating", deliveryStatus: "pending" });

    const complete = resolveDeliveryLifecycle({
      generationStatus: "completed",
      deliveredCount: 1,
      expectedCount: 1,
    });
    expect(complete).toEqual({ generationStatus: "completed", deliveryStatus: "completed" });
  });

  it("resolves partially delivered and interrupted partial cases", () => {
    expect(resolveDeliveryLifecycle({
      generationStatus: "completed",
      deliveredCount: 1,
      expectedCount: 2,
    })).toEqual({ generationStatus: "completed", deliveryStatus: "partially_delivered" });

    expect(resolveDeliveryLifecycle({
      generationStatus: "cancelled",
      reason: "interrupted",
    })).toEqual({ generationStatus: "cancelled", deliveryStatus: "interrupted" });
  });

  it("resolves cancelled and failed terminal states", () => {
    expect(resolveDeliveryLifecycle({ generationStatus: "cancelled", reason: "client_disconnect" }))
      .toEqual({ generationStatus: "cancelled", deliveryStatus: "cancelled" });
    expect(resolveDeliveryLifecycle({ generationStatus: "failed" }))
      .toEqual({ generationStatus: "failed", deliveryStatus: "failed" });
  });

  it("routes voice normal, interrupted, cancelled, and error terminals through the coordinator", () => {
    const normal = createVoiceCanonicalTerminalResponse({
      turnId: "voice-coordinator-normal",
      event: "turn_complete",
      payload: { text: "Spoken answer.", segmentCount: 1 },
      textSegments: [{ index: 0, text: "Spoken answer." }],
      audioSegments: [{ index: 0, delivered: true, acknowledged: false }],
      deliveredSegments: 1,
    });
    expect(normal).toMatchObject({
      generationStatus: "completed",
      deliveryStatus: "partially_delivered",
      channel: "voice",
    });

    const interrupted = createVoiceCanonicalTerminalResponse({
      turnId: "voice-coordinator-interrupted",
      event: "cancelled",
      payload: { reason: "interrupted" },
      generatedText: "Partial draft",
      deliveredSegments: 1,
    });
    expect(interrupted.deliveryStatus).toBe("interrupted");

    const cancelled = createVoiceCanonicalTerminalResponse({
      turnId: "voice-coordinator-cancelled",
      event: "cancelled",
      payload: { reason: "client_disconnect" },
      deliveredSegments: 0,
    });
    expect(cancelled.deliveryStatus).toBe("cancelled");

    const failed = createVoiceCanonicalTerminalResponse({
      turnId: "voice-coordinator-error",
      event: "error",
      payload: { stage: "tts", segmentIndex: 1 },
      deliveredSegments: 1,
      generatedText: "Partial draft",
    });
    expect(failed).toMatchObject({
      generationStatus: "failed",
      deliveryStatus: "partially_delivered",
    });

    expect(adaptVoiceCanonicalResponseToNdjsonTerminal(
      { text: "Spoken answer.", segmentCount: 1 },
      normal,
    ).response).toBe(normal);
  });

  it("transitions an existing coordinator state", () => {
    expect(transitionDeliveryCoordinator(createDeliveryCoordinator(), {
      generationStatus: "completed",
      deliveredCount: 1,
      expectedCount: 1,
    })).toEqual({ generationStatus: "completed", deliveryStatus: "completed" });
  });

  it("keeps text SSE final and done payload parity through the adapter", () => {
    const canonical = createTextCanonicalResponse({
      turnId: "text-coordinator-001",
      content: "Coordinator answer.",
      displayReply: "Coordinator answer.",
    });
    const finalPayload = adaptTextCanonicalResponseToSseFinal(canonical, {
      reply: "Coordinator answer.",
      isAI: true,
    });

    expect(finalPayload).toEqual({
      reply: "Coordinator answer.",
      isAI: true,
      response: canonical,
    });
    expect(canonical.generationStatus).toBe("completed");
    expect(canonical.deliveryStatus).toBe("completed");
    expect(adaptTextCanonicalResponseToSseDone()).toEqual({ ok: true });

    const cancelled = createTextErrorCanonicalResponse({
      turnId: "text-coordinator-002",
      status: "cancelled",
      reason: "interrupted",
    });
    expect(cancelled.generationStatus).toBe("cancelled");
    expect(cancelled.deliveryStatus).toBe("interrupted");
  });
});
