// Fish Audio speech through Vercel AI Gateway. One prepared request in, one WAV
// buffer out. Paragraph splitting is available for the legacy batching opt-out.
//
// fish-audio/s3-pro is free on the Gateway through 2026-12-31. After that date
// the same id bills at normal Gateway rates. Set FISH_GATEWAY_MODEL to swap the
// string without a code change. fish-audio/s3-pro-free is the slower free
// endpoint. Stored direct-API names such as s2.1-pro-free are not Gateway ids
// and stay on fish-audio/s3-pro. Voice ids are unchanged. Raw reference audio
// is not sent: Gateway speech takes a voice id, speed, and output format.

import { splitIntoChunks } from "./chunkSpeech.js";
import { canonicalPcmWav } from "../../frontend/src/voice/live-call/voiceTurnStreamContract.js";

export const FISH_GATEWAY_URL = "https://ai-gateway.vercel.sh/v4/ai/speech-model";
export const FISH_TTS_URL = FISH_GATEWAY_URL;
export const FISH_GATEWAY_MODEL = "fish-audio/s3-pro";
export const FISH_GATEWAY_SLOW_FREE_MODEL = "fish-audio/s3-pro-free";
// The model a blank or legacy profile sends. Swap it with FISH_GATEWAY_MODEL.
export const FISH_FREE_MODEL = FISH_GATEWAY_MODEL;
export const FISH_DEFAULT_REFERENCE_ID = "109e27449de94aa5bcc1e44857d0563b";

const GATEWAY_FISH_MODELS = new Set([
  FISH_GATEWAY_MODEL,
  FISH_GATEWAY_SLOW_FREE_MODEL,
]);

const FISH_LATENCY_MODES = new Set(["low", "normal", "balanced"]);
// A paragraph around this size is one Fish call. Longer blocks are grouped
// from whole sentences so a ramble does not sit in one 20s request.
export const FISH_PARAGRAPH_CHAR_BUDGET = 480;
const FISH_PARAGRAPH_PAUSE_MS = 360;

export function resolveFishModel(requested, env = process.env) {
  const raw = String(requested || "").trim();
  const override = String(env?.FISH_GATEWAY_MODEL || "").trim();
  const model = override || (GATEWAY_FISH_MODELS.has(raw) ? raw : FISH_GATEWAY_MODEL);
  return { model, modelCoerced: Boolean(raw) && raw !== model };
}

export function resolveFishReferenceId(...candidates) {
  for (const candidate of candidates) {
    const id = String(candidate || "").trim();
    if (id) return id;
  }
  return FISH_DEFAULT_REFERENCE_ID;
}

export function resolveFishLatency(value) {
  const latency = String(value || "").trim().toLowerCase();
  return FISH_LATENCY_MODES.has(latency) ? latency : "balanced";
}

function splitOversizedFishPiece(text, budget) {
  const parts = [];
  let remaining = String(text || "").trim();
  while (remaining.length > budget) {
    let splitAt = remaining.lastIndexOf(",", budget);
    if (splitAt < Math.floor(budget * 0.45)) {
      splitAt = remaining.lastIndexOf(" ", budget);
    }
    if (splitAt <= 0) splitAt = budget;
    const part = remaining.slice(0, splitAt).replace(/^[,\s]+/, "").trim();
    if (part) parts.push(part);
    remaining = remaining.slice(splitAt).replace(/^[,\s]+/, "").trim();
  }
  if (remaining) parts.push(remaining);
  return parts;
}

export function splitFishSpeech(text, {
  budget = FISH_PARAGRAPH_CHAR_BUDGET,
  maxChunks = Infinity,
} = {}) {
  const source = String(text || "").replace(/\r\n/g, "\n").trim();
  const limit = Number.isFinite(Number(budget)) && Number(budget) >= 80
    ? Math.round(Number(budget))
    : FISH_PARAGRAPH_CHAR_BUDGET;
  if (!source) return [];

  const blocks = source
    .split(/\n{2,}/)
    .map((block) => block.replace(/[ \t]*\n[ \t]*/g, " ").trim())
    .filter(Boolean);
  const pieces = [];

  for (const block of blocks) {
    if (block.length <= limit) {
      pieces.push(block);
      continue;
    }

    const sentences = splitIntoChunks(block);
    if (sentences.length <= 1) {
      pieces.push(...splitOversizedFishPiece(block, limit));
      continue;
    }

    let group = "";
    const flush = () => {
      if (!group) return;
      pieces.push(group);
      group = "";
    };

    for (const sentence of sentences) {
      const sentenceText = String(sentence?.text || "").trim();
      if (!sentenceText) continue;
      if (sentenceText.length > limit) {
        flush();
        pieces.push(...splitOversizedFishPiece(sentenceText, limit));
        continue;
      }
      const next = group ? `${group} ${sentenceText}` : sentenceText;
      if (group && next.length > limit) {
        flush();
        group = sentenceText;
      } else {
        group = next;
      }
    }
    flush();
  }

  let outputPieces = pieces;
  const chunkLimit = Number(maxChunks);
  if (chunkLimit === 2 && pieces.length > 1) {
    const flattenedText = blocks.join(" ");
    const halfLength = Math.ceil(flattenedText.length / 2);
    const sentencePieces = splitIntoChunks(flattenedText)
      .map((sentence) => String(sentence?.text || "").trim())
      .filter(Boolean)
      .flatMap((sentence) => (
        sentence.length > halfLength
          ? splitOversizedFishPiece(sentence, halfLength)
          : [sentence]
      ));
    const balancedPieces = sentencePieces.length > 1 ? sentencePieces : pieces;
    let splitAt = 1;
    let bestImbalance = Infinity;
    const totalLength = balancedPieces.reduce((sum, piece) => sum + piece.length, 0)
      + balancedPieces.length - 1;
    let leftLength = 0;
    for (let index = 1; index < balancedPieces.length; index += 1) {
      leftLength += balancedPieces[index - 1].length + (index > 1 ? 1 : 0);
      const rightLength = totalLength - leftLength - 1;
      const imbalance = Math.abs(leftLength - rightLength);
      if (imbalance < bestImbalance) {
        bestImbalance = imbalance;
        splitAt = index;
      }
    }
    outputPieces = [
      balancedPieces.slice(0, splitAt).join(" "),
      balancedPieces.slice(splitAt).join(" "),
    ];
  }

  return outputPieces.map((piece, index, all) => ({
    text: piece,
    pauseMs: index === all.length - 1 ? 0 : FISH_PARAGRAPH_PAUSE_MS,
  }));
}

export async function speakFishParagraphs({ text, synthesize, onParagraph, maxChunks } = {}) {
  const chunks = splitFishSpeech(text, { maxChunks });
  const speak = typeof synthesize === "function" ? synthesize : null;
  if (!speak) {
    throw fishError("Fish Audio has no speech function.", 500, "missing_synth");
  }

  const results = [];
  const failures = [];
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    try {
      const audio = await speak({ text: chunk.text });
      const paragraph = {
        ...audio,
        text: chunk.text,
        index,
        sentenceCount: chunks.length,
        pauseMs: chunk.pauseMs,
      };
      results.push(paragraph);
      if (typeof onParagraph === "function") {
        await onParagraph(paragraph);
      }
    } catch (error) {
      if (error?.name === "AbortError" || error?.ttsProviderCode === "aborted") {
        throw error;
      }
      failures.push({
        index,
        message: String(error?.message || "Fish Audio paragraph failed."),
        statusCode: Number(error?.statusCode || 502),
        code: String(error?.ttsProviderCode || "paragraph_failed"),
      });
    }
  }

  if (!results.length) {
    const first = failures[0] || {};
    const error = fishError(
      first.message || "Fish Audio returned no audio.",
      first.statusCode || 502,
      first.code || "paragraph_failed",
    );
    error.fishFailures = failures;
    throw error;
  }

  return { results, failures };
}

export function encodeFishParagraphEvent(paragraph = {}) {
  const buffer = Buffer.isBuffer(paragraph.buffer)
    ? paragraph.buffer
    : Buffer.from(paragraph.buffer || []);
  const telemetry = paragraph.telemetry && typeof paragraph.telemetry === "object"
    ? paragraph.telemetry
    : {};

  return {
    event: "sentence",
    index: Number(paragraph.index || 0),
    sentenceCount: Number(paragraph.sentenceCount || 0),
    pauseMs: Number(paragraph.pauseMs || 0),
    text: String(paragraph.text || ""),
    contentType: String(paragraph.contentType || "audio/wav"),
    engine: String(paragraph.engine || telemetry.chosenEngine || "fish"),
    sfxTimeline: Array.isArray(paragraph.sfx) ? paragraph.sfx : [],
    telemetry: {
      requested: telemetry.requested,
      chosenEngine: telemetry.chosenEngine || paragraph.engine || "fish",
      fallbackUsed: Boolean(telemetry.fallbackUsed),
      fallbackFrom: telemetry.fallbackFrom,
      fallbackReason: telemetry.fallbackReason,
    },
    audioBase64: buffer.toString("base64"),
  };
}

export function clampFishSpeed(rate) {
  const parsed = Number(rate);
  const value = Number.isFinite(parsed) ? parsed : 1;
  return Number(Math.min(2, Math.max(0.5, value)).toFixed(3));
}

function redactSecrets(text, secrets) {
  let out = String(text || "");
  for (const secret of secrets) {
    const key = String(secret || "").trim();
    if (key.length < 8) continue;
    out = out.split(key).join("[redacted]");
    out = out.split(`Bearer ${key}`).join("Bearer [redacted]");
  }
  return out;
}

function fishStatusCode(status) {
  if (status === 400 || status === 401 || status === 402 || status === 429 || status === 503) {
    return status;
  }
  return 502;
}

function fishProviderCode(status) {
  if (status === 400) return "bad_request";
  if (status === 401) return "unauthorized";
  if (status === 402) return "payment_required";
  if (status === 429) return "rate_limited";
  if (status === 503) return "unavailable";
  return "http_error";
}

function fishErrorMessage(status, safeBody) {
  const detail = safeBody ? `: ${safeBody.slice(0, 300)}` : "";
  if (status === 401) return `AI Gateway rejected the API key${detail}`;
  if (status === 402) {
    return `AI Gateway returned 402. Voxis did not switch the Gateway model${detail}`;
  }
  if (status === 400) return `AI Gateway rejected the speech request${detail}`;
  if (status === 429) return `AI Gateway rate limit reached${detail}`;
  if (status === 503) return `AI Gateway speech is unavailable${detail}`;
  return `AI Gateway speech failed with ${status}${detail}`;
}

function fishError(message, statusCode, code) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.ttsProvider = "fish";
  error.ttsProviderCode = code;
  return error;
}

function decodeGatewayAudio(raw) {
  let parsed;
  try {
    parsed = JSON.parse(String(raw || ""));
  } catch {
    throw fishError("AI Gateway returned a speech response that was not JSON.", 502, "bad_response");
  }
  const audioField = String(parsed?.audio || "").trim();
  if (!audioField) {
    throw fishError("AI Gateway returned an empty audio file.", 502, "empty_audio");
  }
  const base64 = audioField.startsWith("data:")
    ? audioField.slice(audioField.indexOf(",") + 1)
    : audioField;
  const buffer = Buffer.from(base64, "base64");
  if (!buffer.length) {
    throw fishError("AI Gateway returned an empty audio file.", 502, "empty_audio");
  }
  // Gateway Fish writes a placeholder chunk length near 4GB. Playing that
  // header makes Chrome stop pumping the renderer. Replace it with a 44-byte
  // PCM header over the samples that actually arrived.
  const playable = canonicalPcmWav(buffer);
  if (playable === buffer) return buffer;
  return Buffer.from(playable.buffer, playable.byteOffset, playable.byteLength);
}

export async function synthesizeFishSpeech({
  text,
  apiKey,
  referenceId,
  model,
  speed,
  latency,
  referenceAudio,
  signal,
  timeoutMs,
  fetchImpl,
} = {}) {
  const key = String(apiKey || "").trim();
  if (!key) {
    throw fishError(
      "Fish Audio through AI Gateway needs AI_GATEWAY_API_KEY.",
      500,
      "missing_key",
    );
  }

  const spoken = String(text || "").trim();
  if (!spoken) {
    throw fishError("Fish Audio received empty text.", 400, "empty_text");
  }

  const resolved = resolveFishModel(model);
  const voiceId = resolveFishReferenceId(referenceId);
  // Latency, normalize, prosody volume, and raw reference audio are direct
  // Fish fields. Gateway speech accepts voice, speed, and outputFormat.
  void latency;
  void referenceAudio;
  const prosodySpeed = clampFishSpeed(speed);
  const limitMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Math.round(Number(timeoutMs))
    : 20_000;

  const controller = new AbortController();
  let abortReason = "";
  const timer = setTimeout(() => {
    abortReason = abortReason || "timeout";
    controller.abort();
  }, limitMs);
  const onCallerAbort = () => {
    abortReason = "caller";
    controller.abort();
  };
  if (signal) {
    if (signal.aborted) onCallerAbort();
    else signal.addEventListener("abort", onCallerAbort, { once: true });
  }

  const started = Date.now();
  let firstByteMs = null;
  const markFirstByte = () => {
    if (firstByteMs == null) firstByteMs = Date.now() - started;
  };
  const doFetch = fetchImpl || globalThis.fetch;

  try {
    if (controller.signal.aborted && abortReason === "caller") {
      throw fishError("Fish Audio request was cancelled.", 499, "aborted");
    }

    const response = await doFetch(FISH_TTS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "ai-gateway-protocol-version": "0.0.1",
        "ai-speech-model-specification-version": "4",
        "ai-model-id": resolved.model,
      },
      body: JSON.stringify({
        text: spoken,
        voice: voiceId,
        outputFormat: "wav",
        speed: prosodySpeed,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const raw = typeof response.text === "function"
        ? await response.text().catch(() => "")
        : "";
      const safe = redactSecrets(raw, [key]);
      const error = fishError(
        fishErrorMessage(response.status, safe),
        fishStatusCode(response.status),
        fishProviderCode(response.status),
      );
      error.providerStatus = response.status;
      throw error;
    }

    const raw = typeof response.text === "function" ? await response.text() : "";
    const buffer = decodeGatewayAudio(raw);
    markFirstByte();

    return {
      buffer,
      contentType: "audio/wav",
      engine: "fish",
      byteLength: buffer.length,
      firstByteMs: firstByteMs ?? (Date.now() - started),
      totalMs: Date.now() - started,
      model: resolved.model,
      voiceId,
      modelCoerced: resolved.modelCoerced,
      speed: prosodySpeed,
    };
  } catch (error) {
    if (error?.ttsProvider === "fish") throw error;
    const aborted = error?.name === "AbortError" || controller.signal.aborted;
    if (aborted) {
      if (abortReason === "timeout" && !signal?.aborted) {
        throw fishError(`Fish Audio timed out after ${limitMs}ms.`, 504, "timeout");
      }
      throw fishError("Fish Audio request was cancelled.", 499, "aborted");
    }
    throw fishError(
      `Fish Audio request failed: ${redactSecrets(error?.message || "network error", [key])}`,
      502,
      "network_error",
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", onCallerAbort);
  }
}
