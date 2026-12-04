import { getAuthenticatedActor, resolveOwnedPersona } from "../gatekeeper/authorization.js";
import {
  chatUsesSopro,
  generateSpeechAudio,
  personaHasOpenVoiceReference,
  getTtsHealthStatus,
  isTtsConfigured,
  listPiperVoiceOptions,
  listKokoroVoices,
  listProviderStatus,
  listProviderOptions,
} from "../services/ttsService.js";
import { sanitizeVoiceProfile } from "../services/voiceProfileSanitizer.js";
import { splitIntoChunks } from "../services/chunkSpeech.js";
import { encodeSoproSentenceEvent, synthesizeSoproSentences } from "../services/soproAdapter.js";
import {
  encodeFishParagraphEvent,
  speakFishParagraphs,
  splitFishSpeech,
} from "../services/fishAudioAdapter.js";
import { buildGuideSpeechRequest } from "../services/guideVoice.js";
import { isFishTtsBatchEnabled } from "../services/voiceTurnStream.js";

function setEncodedHeader(res, name, value, { maxBytes = 1800 } = {}) {
  const normalized = String(value || "");
  if (!normalized) {
    return;
  }

  if (Buffer.byteLength(normalized, "utf8") > maxBytes) {
    return;
  }

  res.setHeader(name, normalized);
}

function setEncodedJsonHeader(res, name, payload, options) {
  try {
    setEncodedHeader(res, name, encodeURIComponent(JSON.stringify(payload ?? {})), options);
  } catch {
    // Optional debug headers should never fail the audio response.
  }
}

const TTS_TELEMETRY_HEADER_MAX_BYTES = 1400;

export function encodeTtsTelemetryHeader(payload, maxBytes = TTS_TELEMETRY_HEADER_MAX_BYTES) {
  try {
    const full = encodeURIComponent(JSON.stringify(payload ?? {}));
    if (Buffer.byteLength(full, "utf8") <= maxBytes) {
      return full;
    }
    const compact = {
      requested: payload?.requested,
      chosenEngine: payload?.chosenEngine,
      chosenVoiceId: payload?.chosenVoiceId,
      fallbackUsed: payload?.fallbackUsed,
      fallbackFrom: payload?.fallbackFrom,
      emotionFrame: payload?.emotionFrame,
    };
    const compactEncoded = encodeURIComponent(JSON.stringify(compact));
    if (Buffer.byteLength(compactEncoded, "utf8") <= maxBytes) {
      return compactEncoded;
    }
    if (payload?.emotionFrame && typeof payload.emotionFrame === "object") {
      return encodeURIComponent(JSON.stringify({ emotionFrame: payload.emotionFrame }));
    }
    return "";
  } catch {
    return "";
  }
}

function setTtsTelemetryHeader(res, payload) {
  const encoded = encodeTtsTelemetryHeader(payload);
  if (encoded) {
    res.setHeader("X-Voxis-Tts-Telemetry", encoded);
  }
}

// Read env at call time — NOT at module load time — so dotenv has already run
// regardless of ESM module evaluation order.
function isTtsDebugLockEnabled() {
  return String(process.env.TTS_DEBUG_PROVIDER_LOCK ?? "true").trim().toLowerCase() !== "false";
}

const DEFAULT_TTS_REQUEST_TIMEOUT_MS = 60_000;
const OPENVOICE_REQUEST_TIMEOUT_MS = 12 * 60 * 1000;

function getTtsRequestTimeoutMs(voiceProfile, personality, surface = "") {
  if (chatUsesSopro(voiceProfile, personality, surface)) {
    const configured = Number(process.env.SOPRO_REQUEST_TIMEOUT_MS || 240000);
    return Number.isFinite(configured) ? Math.max(30_000, Math.round(configured)) : 240000;
  }
  const engine = inferRequestedEngine(voiceProfile);
  const usesClone = engine === "openvoice"
    || ((engine === "auto" || engine === "kokoro") && personaHasOpenVoiceReference(personality));
  if (usesClone) {
    return OPENVOICE_REQUEST_TIMEOUT_MS;
  }
  // Piper's own budget starts at 90s. The outer request used to stop at 60s
  // and abandon a local Piper line before the program could finish.
  if (engine === "piper") {
    const configured = Number(process.env.PIPER_TIMEOUT_MS || 90_000);
    const piperBudget = Number.isFinite(configured) ? Math.max(90_000, Math.round(configured)) : 90_000;
    return Math.min(180_000, piperBudget + 15_000);
  }
  const configured = Number(process.env.TTS_REQUEST_TIMEOUT_MS || DEFAULT_TTS_REQUEST_TIMEOUT_MS);
  if (!Number.isFinite(configured)) {
    return DEFAULT_TTS_REQUEST_TIMEOUT_MS;
  }
  return Math.max(8_000, Math.min(120_000, Math.round(configured)));
}

function inferRequestedEngine(voiceProfile = {}) {
  const envEngine = String(process.env.TTS_ENGINE || "").trim().toLowerCase();
  if (envEngine && envEngine !== "auto") {
    return envEngine;
  }

  return String(voiceProfile?.engine || "auto").trim().toLowerCase() || "auto";
}

async function generateSpeechAudioWithTimeout(options, timeoutMs) {
  const controller = new AbortController();
  const callerSignal = options?.signal;
  const onCallerAbort = () => controller.abort(callerSignal?.reason || "aborted");
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort(callerSignal.reason || "aborted");
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }

  let timer = null;
  const work = generateSpeechAudio({
    ...options,
    signal: controller.signal,
  });

  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort("timeout");
          const error = new Error(
            `Speech synthesis timed out after ${timeoutMs}ms before the provider returned audio. Try shorter text, enable sentence chunking in playback, or increase TTS_REQUEST_TIMEOUT_MS.`,
          );
          error.statusCode = 504;
          error.ttsProvider = inferRequestedEngine(options?.voiceProfile);
          error.ttsProviderCode = "backend_timeout";
          error.providerStatus = 504;
          reject(error);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
    callerSignal?.removeEventListener?.("abort", onCallerAbort);
    work.catch(() => {});
  }
}

function summarizeRouting(health = null) {
  const allowedEngines = Array.isArray(health?.routing?.allowedEngines)
    ? health.routing.allowedEngines.map((engine) => String(engine || "").trim().toLowerCase()).filter(Boolean)
    : [];

  const debugLockEnabled = Boolean(health?.routing?.debugLockEnabled);
  const requestedEngine = String(health?.routing?.requestedEngine || inferRequestedEngine()).trim().toLowerCase();
  const cartesiaAvailable = Boolean(health?.engines?.cartesia?.available);

  return {
    debugLockEnabled,
    allowedEngines,
    requestedEngine,
    cartesiaAvailable,
    cartesiaOnly: debugLockEnabled
      && allowedEngines.filter((engine) => engine !== "openvoice").every((engine) => engine === "cartesia")
      && allowedEngines.includes("cartesia"),
  };
}

export async function listPiperVoicesHandler(req, res, next) {
  try {
    const payload = await listPiperVoiceOptions();
    return res.json(payload);
  } catch (error) {
    return next(error);
  }
}

export function listKokoroVoicesHandler(req, res) {
  return res.json(listKokoroVoices());
}

export function listProviderStatusHandler(req, res) {
  return res.json(listProviderStatus());
}

export async function listProviderOptionsHandler(req, res, next) {
  try {
    const provider = String(req.query.provider || "").trim().toLowerCase();
    if (!provider) {
      return res.status(400).json({ error: "provider query param is required." });
    }

    const payload = await listProviderOptions(provider);
    return res.json(payload);
  } catch (error) {
    return next(error);
  }
}

async function writeSoproSentenceStream(req, res, options, timeoutMs) {
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("X-Accel-Buffering", "no");
  res.setHeader("X-Voxis-Tts-Sentence-Stream", "1");
  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }

  let disconnected = false;
  const markClosed = () => {
    if (!res.writableEnded) disconnected = true;
  };
  res.on("close", markClosed);

  const writeLine = async (payload) => {
    if (disconnected || res.writableEnded) return false;
    const ok = res.write(`${JSON.stringify(payload)}\n`);
    if (!ok) {
      await new Promise((resolve) => res.once("drain", resolve));
    }
    return !disconnected && !res.writableEnded;
  };

  try {
    const results = await synthesizeSoproSentences({
      text: options.text,
      personalityId: options.personality?.id,
      synthesize: ({ text }) => generateSpeechAudioWithTimeout({
        ...options,
        text,
      }, timeoutMs),
      onSentenceReady: async (sentence) => {
        if (disconnected) {
          const error = new Error("Client closed the Sopro sentence stream.");
          error.name = "AbortError";
          throw error;
        }
        await writeLine(encodeSoproSentenceEvent(sentence));
      },
    });
    await writeLine({ event: "done", sentenceCount: results.length });
    res.end();
  } catch (error) {
    if (res.writableEnded) return;
    if (error?.name === "AbortError") {
      res.end();
      return;
    }
    await writeLine({
      event: "error",
      message: String(error?.message || "Sopro sentence failed."),
    });
    res.end();
  } finally {
    res.off("close", markClosed);
  }
}

async function writeFishParagraphStream(req, res, options, timeoutMs) {
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("X-Accel-Buffering", "no");
  res.setHeader("X-Voxis-Tts-Sentence-Stream", "1");
  res.setHeader("X-Voxis-Tts-Engine", "fish");
  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }

  let disconnected = false;
  const abort = new AbortController();
  const markClosed = () => {
    if (!res.writableEnded) {
      disconnected = true;
      abort.abort("client_disconnect");
    }
  };
  res.on("close", markClosed);

  const writeLine = async (payload) => {
    if (disconnected || res.writableEnded) return false;
    const ok = res.write(`${JSON.stringify(payload)}\n`);
    if (!ok) {
      await new Promise((resolve) => res.once("drain", resolve));
    }
    return !disconnected && !res.writableEnded;
  };

  try {
    const outcome = await speakFishParagraphs({
      text: options.text,
      maxChunks: options.maxChunks,
      synthesize: ({ text }) => generateSpeechAudioWithTimeout({
        ...options,
        text,
        signal: abort.signal,
      }, timeoutMs),
      onParagraph: async (paragraph) => {
        if (disconnected) {
          const error = new Error("Client closed the Fish paragraph stream.");
          error.name = "AbortError";
          error.ttsProviderCode = "aborted";
          throw error;
        }
        await writeLine(encodeFishParagraphEvent(paragraph));
      },
    });
    await writeLine({
      event: "done",
      sentenceCount: outcome.results.length,
      skipped: outcome.failures.length,
    });
    res.end();
  } catch (error) {
    if (res.writableEnded) return;
    if (error?.name === "AbortError" || error?.ttsProviderCode === "aborted") {
      res.end();
      return;
    }
    await writeLine({
      event: "error",
      message: String(error?.message || "Fish Audio paragraph failed."),
    });
    res.end();
  } finally {
    res.off("close", markClosed);
  }
}

export async function generateGuideSpeechHandler(req, res, next) {
  try {
    const request = buildGuideSpeechRequest(req.body?.text);
    if (!request.text) {
      return res.status(400).json({ error: "Text is required for speech generation." });
    }
    if (!request.voiceProfile.piperModelPath) {
      return res.status(500).json({
        error: "The guide Piper voice is not installed.",
      });
    }

    const timeoutMs = getTtsRequestTimeoutMs(request.voiceProfile, request.personality, null);
    const audio = await generateSpeechAudioWithTimeout({
      personality: request.personality,
      text: request.text,
      voiceProfile: request.voiceProfile,
      speechHint: "",
      userId: null,
      surface: null,
    }, timeoutMs);

    res.setHeader("Content-Type", audio.contentType || "audio/wav");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Voxis-Tts-Engine", audio.engine || "piper");
    res.setHeader("X-Voxis-Guide-Voice", "en_US-amy-medium");
    return res.send(audio.buffer);
  } catch (error) {
    return next(error);
  }
}

export async function generateSpeechHandler(req, res, next) {
  try {
    const personalityId = Number(req.params.id);
    const text = String(req.body.text || "").trim();
    const speechHint = String(req.body?.speechHint || "").trim();

    if (!Number.isInteger(personalityId)) {
      return res.status(400).json({ error: "A valid personality id is required." });
    }

    if (!text) {
      return res.status(400).json({ error: "Text is required for speech generation." });
    }

    const personality = resolveOwnedPersona(req, res, personalityId);
    if (!personality) return;

    const voiceProfile = sanitizeVoiceProfile(req.body.voiceProfile, personality.voiceProfile);
    const ttsHealth = await getTtsHealthStatus();
    const routing = summarizeRouting(ttsHealth);

    if (!isTtsConfigured(voiceProfile)) {
      return res.status(500).json({
        error:
          isTtsDebugLockEnabled()
            ? "TTS debug lock is active and no allowed engine is configured. Configure Cartesia credentials (Settings -> Voice Provider Credentials) or use Kokoro."
            : "TTS is not configured. Configure cloud TTS (TTS_API_KEY/TTS_BASE_URL) or Piper (PIPER_MODEL_PATH) in backend/.env.",
      });
    }

    if (routing.cartesiaOnly && !routing.cartesiaAvailable) {
      return res.status(503).json({
        error:
          "TTS debug lock currently allows only Cartesia, but Cartesia is not available. " +
          "Add Cartesia credentials/settings or disable TTS_DEBUG_PROVIDER_LOCK to allow fallback engines.",
        details: {
          provider: "cartesia",
          providerCode: "locked_provider_unavailable",
          providerStatus: 503,
        },
      });
    }

    const actor = getAuthenticatedActor(req);
    const chatReply = req.body?.chatReply === true;
    const surface = chatReply ? "chat" : null;
    const timeoutMs = getTtsRequestTimeoutMs(voiceProfile, personality, surface);
    const fishChatChunks = splitFishSpeech(text, { maxChunks: 2 });
    if (
      chatReply
      && inferRequestedEngine(voiceProfile) === "fish"
      && !isFishTtsBatchEnabled()
      && fishChatChunks.length > 1
    ) {
      await writeFishParagraphStream(req, res, {
        personality,
        text,
        maxChunks: 2,
        voiceProfile,
        speechHint,
        userId: actor?.localUserId ?? null,
        surface: "chat",
      }, timeoutMs);
      return;
    }
    if (chatReply && chatUsesSopro(voiceProfile, personality, "chat") && splitIntoChunks(text).length > 1) {
      await writeSoproSentenceStream(req, res, {
        personality,
        text,
        voiceProfile,
        speechHint,
        userId: actor?.localUserId ?? null,
        surface: "chat",
      }, timeoutMs);
      return;
    }
    const audio = await generateSpeechAudioWithTimeout({
      personality,
      text,
      voiceProfile,
      speechHint,
      userId: actor?.localUserId ?? null,
      surface,
    }, timeoutMs);

    res.setHeader("Content-Type", audio.contentType);
    res.setHeader("Cache-Control", "no-store");
    setEncodedHeader(res, "X-Voxis-Directed-Text", encodeURIComponent(audio.directedText || text), { maxBytes: 1200 });
    setEncodedHeader(res, "X-Voxis-Synthesis-Text", encodeURIComponent(audio.synthesisText || audio.directedText || text), { maxBytes: 1200 });
    res.setHeader("X-Voxis-Tts-Engine", audio.engine || "unknown");
    setEncodedJsonHeader(res, "X-Voxis-Adjusted-Voice", audio.adjustedVoiceProfile || voiceProfile, { maxBytes: 1400 });
    setEncodedJsonHeader(res, "X-Voxis-Prosody", audio.prosodyEnvelope || {}, { maxBytes: 1400 });
    setTtsTelemetryHeader(res, audio.telemetry || {});
    setEncodedHeader(res, "X-Voxis-Tts-Realism-Chain", encodeURIComponent(String(audio?.realism?.chain || "disabled")), { maxBytes: 1200 });
    setEncodedJsonHeader(res, "X-Voxis-Tts-Realism", audio.realism || {}, { maxBytes: 1400 });
    // New SFX timeline header with timing data
    setEncodedJsonHeader(res, "X-Voxis-Tts-Sfx-Timeline", Array.isArray(audio.sfx) ? audio.sfx : [], { maxBytes: 800 });
    // Backward compatibility: keep old header name
    setEncodedJsonHeader(res, "X-Voxis-Tts-Sfx", Array.isArray(audio.sfx) ? audio.sfx : [], { maxBytes: 800 });
    return res.send(audio.buffer);
  } catch (error) {
    if (error?.ttsProvider) {
      const provider = String(error.ttsProvider || "unknown").trim().toLowerCase();
      const providerCode = String(error.ttsProviderCode || error.ttsProviderStatus || "").trim().toLowerCase();
      const providerStatus = Number(error.providerStatus || 0);
      console.warn("[TTS] Provider synthesis failure", {
        provider,
        providerCode,
        providerStatus,
        statusCode: Number(error.statusCode || 0),
        message: String(error.message || ""),
      });
      const shouldAttachLockHint =
        isTtsDebugLockEnabled() &&
        provider === "cartesia" &&
        (providerCode === "timeout" || providerCode === "network_error" || providerCode === "backend_timeout");

      const lockHint = shouldAttachLockHint
        ? " Debug lock is enabled and Cartesia is currently the active route; " +
          "disable TTS_DEBUG_PROVIDER_LOCK=false (or enable Kokoro) to allow fallback while Cartesia is unstable."
        : "";

      return res.status(Number(error.statusCode || 502)).json({
        error: `${String(error.message || "Speech generation failed.")}${lockHint}`.trim(),
        details: {
          provider,
          providerCode,
          providerStatus,
        },
      });
    }

    return next(error);
  }
}
