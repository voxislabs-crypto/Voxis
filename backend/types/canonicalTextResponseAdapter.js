import { createCanonicalResponse } from "./canonicalResponseContract.js";

export function createTextCanonicalResponse({
  turnId,
  content,
  displayReply,
  isPerformanceOutput = false,
  generationStatus = "completed",
} = {}) {
  return createCanonicalResponse({
    turnId,
    channel: "text",
    content,
    textSegments: String(content || "").trim()
      ? [{ index: 0, text: String(content).trim() }]
      : [],
    audioSegments: [],
    sfxTimeline: [],
    generationStatus,
    deliveryStatus: generationStatus === "completed" ? "completed" : generationStatus,
    channelMetadata: {
      sseEvent: "final",
      displayReply: typeof displayReply === "string" ? displayReply : "",
      isPerformanceOutput: Boolean(isPerformanceOutput),
    },
  });
}

export function createTextErrorCanonicalResponse({ turnId, status = "failed", reason = "" } = {}) {
  if (!["cancelled", "failed", "aborted"].includes(status)) {
    throw new TypeError(`Unknown text response error state: ${status}`);
  }
  return createCanonicalResponse({
    turnId,
    channel: "text",
    content: "",
    textSegments: [],
    audioSegments: [],
    sfxTimeline: [],
    generationStatus: status,
    deliveryStatus: status,
    channelMetadata: { sseEvent: "error", reason: String(reason || "") },
  });
}

export function adaptTextCanonicalResponseToSseFinal(canonicalResponse, legacyPayload = {}) {
  return {
    ...legacyPayload,
    response: canonicalResponse,
  };
}

export function adaptTextCanonicalResponseToSseDone() {
  return { ok: true };
}

export function adaptTextCanonicalResponseToSseError(error) {
  return { error: error?.message || "Chat request failed." };
}
