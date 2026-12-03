// The sidecar still decides when a phrase ended. This sends that clip to
// /stt/transcribe, which calls Fish Transcribe 2 Pro with the name keyterms.
// The sidecar text is kept when that request fails, and when Fish drops a
// wake phrase the sidecar still heard.

import { containsWake, LIVEKIT_TURN_POLICY } from "./VoiceSessionCoordinator.js";

export function chooseUtteranceTranscript(
  fishText,
  sidecarText,
  wakePhrase = LIVEKIT_TURN_POLICY.wakePhrase,
) {
  const fish = String(fishText || "").trim();
  const sidecar = String(sidecarText || "").trim();
  if (!fish) return sidecar;
  if (sidecar && containsWake(sidecar, wakePhrase) && !containsWake(fish, wakePhrase)) {
    return sidecar;
  }
  return fish;
}

export function bytesToBase64(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let binary = "";
  const step = 0x8000;
  for (let index = 0; index < input.length; index += step) {
    binary += String.fromCharCode(...input.subarray(index, index + step));
  }
  return btoa(binary);
}

export async function transcribeLiveUtterance({ authFetch, wav, fallbackText = "" } = {}) {
  const fallback = String(fallbackText || "").trim();
  if (typeof authFetch !== "function" || !wav || wav.byteLength <= 44) {
    return fallback;
  }
  let response;
  try {
    response = await authFetch("/stt/transcribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        audioBase64: bytesToBase64(wav),
        mimeType: "audio/wav",
        language: "en",
      }),
    });
  } catch {
    return fallback;
  }
  if (!response?.ok) {
    return fallback;
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    return fallback;
  }
  const text = String(payload?.text || "").trim();
  return chooseUtteranceTranscript(text, fallback);
}
