// Fish Audio speech-to-text. The live call sends one finished utterance here.
// TTS stays on fishAudioAdapter and is not used by this file.
//
// fish-audio/transcribe-2-pro is free on the Gateway through 2026-12-31.
// Set FISH_STT_MODEL to swap the model string. Keyterms are the spellings
// the transcript should prefer. They are sent on every request, via the
// direct Fish Audio ASR endpoint when keyterms are configured.

export const FISH_TRANSCRIBE_URL = "https://ai-gateway.vercel.sh/v4/ai/transcription-model";
export const FISH_TRANSCRIBE_MODEL = "fish-audio/transcribe-2-pro";
export const FISH_STT_PROVIDER = "fish-audio";
export const FISH_STT_OPTIONS_KEY = "fishAudio";

// The Vercel AI Gateway transcription surface cannot carry Fish keyterms: it is
// built on the AI SDK transcription options, and the fishAudio provider options
// only forward language and ignoreTimestamps. Keyterms sent as
// providerOptions.fishAudio.keyterms are dropped before the Fish model sees them,
// so transcripts kept misspelling the wake names ("Voxes", "boxes", "Aura").
// The Fish Audio ASR endpoint is the documented place that accepts keyterms for
// transcribe-2-pro, so keyterm-bearing STT now calls Fish directly. Requests
// without keyterms keep using the Gateway. TTS is not touched here and stays on
// the Gateway through fishAudioAdapter.
export const FISH_STT_DIRECT_URL = "https://api.fish.audio/v1/asr";
export const FISH_STT_DIRECT_MODEL = "transcribe-2-pro";

// Names the recognizer keeps rewriting. Listed only when they are actually
// said often: a term that is never spoken can show up anyway.
export const FISH_STT_KEYTERMS = ["Voxis", "Ara"];

const KEYTERM_LIMIT = 128;
const KEYTERM_CHARS = 50;
const KEYTERM_WORDS = 8;
const SPEAKER_TOKEN = /<\|speaker:\d+\|>/g;

export function resolveFishSttModel(env = process.env) {
  const override = String(env?.FISH_STT_MODEL || "").trim();
  return override || FISH_TRANSCRIBE_MODEL;
}

export function normalizeFishKeyterms(terms = FISH_STT_KEYTERMS) {
  const source = Array.isArray(terms) ? terms : [terms];
  const kept = [];
  const seen = new Set();
  for (const term of source) {
    const text = String(term || "").replace(/\s+/g, " ").trim();
    if (!text || text.length > KEYTERM_CHARS) continue;
    if (/[,\\<>[\]{}]/.test(text) || /[\r\n]/.test(text)) continue;
    if (text.split(" ").length > KEYTERM_WORDS) continue;
    if (seen.has(text)) continue;
    seen.add(text);
    kept.push(text);
    if (kept.length >= KEYTERM_LIMIT) break;
  }
  return kept;
}

export function cleanFishTranscript(text) {
  return String(text || "")
    .replace(SPEAKER_TOKEN, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function fishTranscriptionRequest({
  audioBase64,
  mediaType = "audio/wav",
  language = "en",
  keyterms = FISH_STT_KEYTERMS,
  env = process.env,
} = {}) {
  const terms = normalizeFishKeyterms(keyterms);
  const fish = {
    keyterms: terms,
    ignoreTimestamps: true,
  };
  const lang = String(language || "").trim();
  if (lang && lang.toLowerCase() !== "auto") {
    fish.language = lang;
  }
  return {
    model: resolveFishSttModel(env),
    body: {
      audio: String(audioBase64 || ""),
      mediaType: String(mediaType || "audio/wav"),
      providerOptions: {
        [FISH_STT_OPTIONS_KEY]: fish,
      },
    },
  };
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

function sttError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function providerMessage(payload, status) {
  const nested = payload?.error?.message || payload?.error || payload?.message;
  if (nested && typeof nested !== "object") return String(nested);
  return `Fish Audio transcription returned ${status}.`;
}

function sttTimeoutMs(timeoutMs) {
  const parsed = Number(timeoutMs);
  const value = Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 20_000;
  return value;
}

function buildFishSttForm(buffer, mediaType, language, terms) {
  // multipart/form-data: one audio file, one ignore_timestamps value, and one
  // keyterms field per term (the Fish ASR endpoint reads keyterms once per term).
  const form = new FormData();
  form.append("audio", new Blob([buffer], { type: mediaType || "audio/wav" }), "audio.wav");
  const lang = String(language || "").trim();
  if (lang && lang.toLowerCase() !== "auto") {
    form.append("language", lang);
  }
  form.append("ignore_timestamps", "true");
  for (const term of terms) {
    form.append("keyterms", term);
  }
  return form;
}

async function fetchFishSttResponse({ doFetch, url, init }) {
  try {
    return await doFetch(url, init);
  } catch (error) {
    const timedOut = error?.name === "AbortError";
    throw sttError(
      timedOut ? "Fish Audio transcription timed out." : "Failed to reach Fish Audio transcription.",
      timedOut ? 504 : 502,
    );
  }
}

async function settleFishSttResponse({
  response,
  key,
  model,
  language,
  buffer,
  terms,
}) {
  const raw = typeof response.text === "function" ? await response.text().catch(() => "") : "";
  let payload = null;
  try {
    payload = raw ? JSON.parse(raw) : null;
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const detail = redactSecrets(providerMessage(payload, response.status), [key]);
    const status = response.status === 401 || response.status === 403 || response.status === 413
      ? response.status
      : 502;
    throw sttError(detail, status);
  }

  const text = cleanFishTranscript(payload?.text || payload?.transcript || "");
  if (!text) {
    throw sttError("Fish Audio transcription returned an empty transcript.", 502);
  }

  const warnings = Array.isArray(payload?.warnings) ? payload.warnings : [];
  const detectedLanguage = String(payload?.language || payload?.language_code || language || "").trim();
  return {
    text,
    provider: FISH_STT_PROVIDER,
    model,
    language: detectedLanguage || "en",
    bytes: buffer.length,
    keyterms: terms,
    warnings,
  };
}

export async function transcribeWithFish({
  audio,
  mediaType = "audio/wav",
  language = "en",
  keyterms = FISH_STT_KEYTERMS,
  apiKey,
  timeoutMs = 20_000,
  fetchImpl,
  env = process.env,
} = {}) {
  const terms = normalizeFishKeyterms(keyterms);
  const buffer = Buffer.isBuffer(audio) ? audio : Buffer.from(audio || []);
  if (!buffer.length) {
    throw sttError("audioBase64 did not decode into audio bytes.", 400);
  }

  const limitMs = sttTimeoutMs(timeoutMs);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limitMs);
  const doFetch = fetchImpl || globalThis.fetch;

  try {
    // Keyterms only reach the Fish model on the direct ASR endpoint: the Gateway
    // transcription path drops them. Send keyterm-bearing STT to Fish directly and
    // keep the Gateway for keyterm-less requests.
    if (terms.length > 0) {
      const fishKey = String(apiKey || env?.FISH_API_KEY || env?.FISH_AUDIO_API_KEY || "").trim();
      if (!fishKey) {
        throw sttError("Fish Audio transcription needs a Fish Audio API key (FISH_API_KEY).", 500);
      }

      const response = await fetchFishSttResponse({
        doFetch,
        url: FISH_STT_DIRECT_URL,
        init: {
          method: "POST",
          headers: {
            Authorization: `Bearer ${fishKey}`,
            "model": FISH_STT_DIRECT_MODEL,
          },
          body: buildFishSttForm(buffer, mediaType, language, terms),
          signal: controller.signal,
        },
      });
      const result = await settleFishSttResponse({
        response,
        key: fishKey,
        model: FISH_STT_DIRECT_MODEL,
        language,
        buffer,
        terms,
      });
      return result;
    }

    const gatewayKey = String(apiKey || env?.AI_GATEWAY_API_KEY || "").trim();
    if (!gatewayKey) {
      throw sttError("Fish Audio transcription through AI Gateway needs AI_GATEWAY_API_KEY.", 500);
    }

    const request = fishTranscriptionRequest({
      audioBase64: buffer.toString("base64"),
      mediaType,
      language,
      keyterms: [],
      env,
    });
    const response = await fetchFishSttResponse({
      doFetch,
      url: FISH_TRANSCRIBE_URL,
      init: {
        method: "POST",
        headers: {
          Authorization: `Bearer ${gatewayKey}`,
          "Content-Type": "application/json",
          "ai-gateway-protocol-version": "0.0.1",
          "ai-transcription-model-specification-version": "4",
          "ai-model-id": request.model,
        },
        body: JSON.stringify(request.body),
        signal: controller.signal,
      },
    });
    return await settleFishSttResponse({
      response,
      key: gatewayKey,
      model: request.model,
      language,
      buffer,
      terms,
    });
  } finally {
    clearTimeout(timer);
  }
}
