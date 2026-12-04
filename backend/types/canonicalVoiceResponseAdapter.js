import { createCanonicalResponse } from "./canonicalResponseContract.js";
import { resolveDeliveryLifecycle } from "../services/deliveryCoordinator.js";

export function addVoiceTextSegment(textSegments, { index, segmentId, text } = {}) {
  const normalizedIndex = Number.isInteger(index) ? index : textSegments.length;
  textSegments.push({
    index: normalizedIndex,
    segmentId: typeof segmentId === "string" ? segmentId : null,
    text: String(text || "").trim(),
  });
}

export function addVoiceAudioSegment(audioSegments, segment = {}) {
  audioSegments.push({
    index: Number.isInteger(segment.index) ? segment.index : audioSegments.length,
    segmentId: typeof segment.segmentId === "string" ? segment.segmentId : null,
    contentType: typeof segment.contentType === "string" ? segment.contentType : null,
    byteLength: Number.isFinite(Number(segment.byteLength)) ? Number(segment.byteLength) : 0,
    delivered: segment.delivered === true,
    acknowledged: segment.acknowledged === true,
  });
}

export function addVoiceSfxEvent(sfxTimeline, sfx) {
  sfxTimeline.push(typeof sfx === "object" && sfx !== null
    ? { ...sfx }
    : { tag: String(sfx) });
}

export function createVoiceCanonicalTerminalResponse({
  turnId,
  event,
  payload = {},
  textSegments = [],
  audioSegments = [],
  sfxTimeline = [],
  deliveredSegments = 0,
  generatedText = "",
} = {}) {
  if (event === "turn_complete") {
    const lifecycle = resolveDeliveryLifecycle({
      generationStatus: "completed",
      deliveredCount: 0,
      expectedCount: Number(payload.segmentCount) || textSegments.length,
    });
    return createCanonicalResponse({
      turnId,
      channel: "voice",
      content: payload.text,
      textSegments,
      audioSegments,
      sfxTimeline,
      generationStatus: lifecycle.generationStatus,
      deliveryStatus: lifecycle.deliveryStatus,
      channelMetadata: {
        acknowledgedIndexes: [],
        deliveredSegments,
        segmentCount: payload.segmentCount,
      },
    });
  }
  if (event === "cancelled") {
    const lifecycle = resolveDeliveryLifecycle({
      generationStatus: "cancelled",
      reason: payload.reason,
    });
    return createCanonicalResponse({
      turnId,
      channel: "voice",
      content: generatedText,
      textSegments,
      audioSegments,
      sfxTimeline,
      generationStatus: lifecycle.generationStatus,
      deliveryStatus: lifecycle.deliveryStatus,
      channelMetadata: {
        reason: payload.reason,
        acknowledgedIndexes: [],
        deliveredSegments,
      },
    });
  }
  if (event === "error") {
    const lifecycle = resolveDeliveryLifecycle({
      generationStatus: "failed",
      deliveredCount: deliveredSegments,
      expectedCount: payload.segmentIndex == null ? deliveredSegments : payload.segmentIndex + 1,
    });
    return createCanonicalResponse({
      turnId,
      channel: "voice",
      content: generatedText,
      textSegments,
      audioSegments,
      sfxTimeline,
      generationStatus: lifecycle.generationStatus,
      deliveryStatus: deliveredSegments > 0 ? "partially_delivered" : lifecycle.deliveryStatus,
      channelMetadata: {
        stage: payload.stage,
        acknowledgedIndexes: [],
        deliveredSegments,
      },
    });
  }
  throw new TypeError(`Unsupported voice terminal event: ${event}`);
}

export function adaptVoiceCanonicalResponseToNdjsonTerminal(payload, canonicalResponse) {
  return { ...payload, response: canonicalResponse };
}
