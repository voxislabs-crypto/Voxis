import { createCanonicalResponse } from "./canonicalResponseContract.js";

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
    return createCanonicalResponse({
      turnId,
      channel: "voice",
      content: payload.text,
      textSegments,
      audioSegments,
      sfxTimeline,
      generationStatus: "completed",
      deliveryStatus: deliveredSegments > 0 ? "partially_delivered" : "pending",
      channelMetadata: {
        acknowledgedIndexes: [],
        deliveredSegments,
        segmentCount: payload.segmentCount,
      },
    });
  }
  if (event === "cancelled") {
    return createCanonicalResponse({
      turnId,
      channel: "voice",
      content: generatedText,
      textSegments,
      audioSegments,
      sfxTimeline,
      generationStatus: "cancelled",
      deliveryStatus: payload.reason === "interrupted" ? "interrupted" : "cancelled",
      channelMetadata: {
        reason: payload.reason,
        acknowledgedIndexes: [],
        deliveredSegments,
      },
    });
  }
  if (event === "error") {
    return createCanonicalResponse({
      turnId,
      channel: "voice",
      content: generatedText,
      textSegments,
      audioSegments,
      sfxTimeline,
      generationStatus: "failed",
      deliveryStatus: deliveredSegments > 0 ? "partially_delivered" : "failed",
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
