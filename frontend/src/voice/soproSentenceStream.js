// Chat Sopro replies with more than one sentence arrive as NDJSON.
// Each line is one finished WAV. Playback can start before the later lines exist.
// Fish paragraph lines use the same reader. Their WAV header is repaired here
// so a placeholder data-chunk length cannot freeze playback.

import { canonicalPcmWav } from "./live-call/voiceTurnStreamContract.js";

export function isSoproSentenceStream(response) {
  const type = String(response?.headers?.get?.("content-type") || "");
  return type.includes("application/x-ndjson");
}

export function decodeBase64Audio(audioBase64) {
  const binary = atob(String(audioBase64 || ""));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return canonicalPcmWav(bytes);
}

export function parseSoproSentenceLine(line) {
  const trimmed = String(line || "").trim();
  if (!trimmed) return null;
  const event = JSON.parse(trimmed);
  if (!event || typeof event !== "object" || event.event !== "sentence") {
    return event && typeof event === "object" ? event : null;
  }

  const { audioBase64, ...rest } = event;
  return {
    ...rest,
    pauseMs: Number(event.pauseMs || 0),
    index: Number(event.index || 0),
    sentenceCount: Number(event.sentenceCount || 0),
    text: String(event.text || ""),
    contentType: String(event.contentType || "audio/wav"),
    engine: String(event.engine || "sopro"),
    sfxTimeline: Array.isArray(event.sfxTimeline) ? event.sfxTimeline : [],
    bytes: decodeBase64Audio(audioBase64),
  };
}

export async function readSoproSentenceStream(response, { signal, onSentence } = {}) {
  if (!response?.body?.getReader) {
    throw new Error("Sopro sentence stream has no body.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  const sentences = [];

  const consume = (line) => {
    const event = parseSoproSentenceLine(line);
    if (!event) return;
    if (event.event === "error") {
      const error = new Error(event.message || "Sopro sentence failed.");
      error.partialSentences = sentences.slice();
      throw error;
    }
    if (event.event !== "sentence") return;
    sentences.push(event);
    onSentence?.(event, sentences);
  };

  try {
    while (true) {
      if (signal?.aborted) {
        const error = new Error("Aborted");
        error.name = "AbortError";
        throw error;
      }
      const { value, done } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) consume(line);
    }
    pending += decoder.decode();
    if (pending.trim()) consume(pending);
  } finally {
    reader.releaseLock?.();
  }

  return sentences;
}
