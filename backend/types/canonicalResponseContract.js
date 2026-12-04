import { isDeliveryLifecycleState } from "./canonicalTurnContract.js";

export const RESPONSE_GENERATION_STATES = Object.freeze([
  "generating",
  "completed",
  "cancelled",
  "failed",
  "aborted",
]);

export function createCanonicalResponse({
  turnId,
  channel,
  content = "",
  textSegments = [],
  audioSegments = [],
  sfxTimeline = [],
  generationStatus = "generating",
  deliveryStatus = "pending",
  channelMetadata = {},
} = {}) {
  if (typeof turnId !== "string" || !turnId.trim() || turnId.length > 200) {
    throw new TypeError("A canonical response requires a stable turnId.");
  }
  if (!["text", "voice"].includes(channel)) {
    throw new TypeError("A canonical response requires text or voice channel identity.");
  }
  if (!RESPONSE_GENERATION_STATES.includes(generationStatus)) {
    throw new TypeError(`Unknown response generation state: ${generationStatus}`);
  }
  if (!isDeliveryLifecycleState(deliveryStatus)) {
    throw new TypeError(`Unknown response delivery state: ${deliveryStatus}`);
  }

  const normalizedContent = String(content || "").trim();
  const normalizedTextSegments = (Array.isArray(textSegments) ? textSegments : [])
    .map((segment, position) => {
      const text = String(segment?.text ?? segment ?? "").trim();
      return Object.freeze({
        index: Number.isInteger(segment?.index) ? segment.index : position,
        segmentId: typeof segment?.segmentId === "string" ? segment.segmentId : null,
        text,
      });
    })
    .filter((segment) => segment.text);
  const normalizedAudioSegments = (Array.isArray(audioSegments) ? audioSegments : [])
    .map((segment, position) => Object.freeze({
      index: Number.isInteger(segment?.index) ? segment.index : position,
      segmentId: typeof segment?.segmentId === "string" ? segment.segmentId : null,
      contentType: typeof segment?.contentType === "string" ? segment.contentType : null,
      byteLength: Number.isFinite(Number(segment?.byteLength)) ? Number(segment.byteLength) : 0,
      delivered: segment?.delivered === true,
      acknowledged: segment?.acknowledged === true,
    }));

  return Object.freeze({
    turnId,
    channel,
    content: normalizedContent,
    textSegments: Object.freeze(normalizedTextSegments),
    audioSegments: Object.freeze(normalizedAudioSegments),
    sfxTimeline: Object.freeze(
      (Array.isArray(sfxTimeline) ? sfxTimeline : []).map((event) =>
        Object.freeze(structuredClone(event && typeof event === "object" ? event : { value: event }))
      )
    ),
    generationStatus,
    deliveryStatus,
    channelMetadata: Object.freeze(structuredClone(
      channelMetadata && typeof channelMetadata === "object" ? channelMetadata : {}
    )),
  });
}
