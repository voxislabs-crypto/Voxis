import { getPersonalityById } from "../models/personalityModel.js";
import { generateSpeechAudio, isGatewayFishTts, resolveSpeechEngine } from "../services/ttsService.js";
import { sanitizeVoiceProfile } from "../services/voiceProfileSanitizer.js";
import {
  finalizeInternalVoiceReply,
  finishAdvancedChatTurn,
  internalChatHandler,
  persistAdvancedChatTurn,
  prepareInternalChatTurn,
  refreshCanonicalVoiceHistory,
} from "./internalChatController.js";
import { voiceDeliveryStore } from "../models/voiceDeliveryModel.js";
import { canonicalTurnStore } from "../models/canonicalTurnModel.js";
import { resolveDeliveryLifecycle } from "../services/deliveryCoordinator.js";
import { buildVoiceInterruptionContext } from "../services/voiceInterruptedTurn.js";
import { emitVoiceStage, voiceMonotonicNow } from "../../frontend/src/voice/live-call/voiceTelemetry.js";
import { VOICE_TURN_STREAM_MEDIA_TYPE } from "../../frontend/src/voice/live-call/voiceTurnStreamContract.js";
import { readVoiceAudio, storeVoiceAudio } from "../services/voiceAudioStore.js";
import { getAuthenticatedActor, resolveOwnedPersona } from "../gatekeeper/authorization.js";
import { generateChatCompletionStreamWithMeta } from "../services/llmService.js";
import {
  createNdjsonResponseWriter,
  isFishTtsBatchEnabled,
  isVoiceTurnStreamRequested,
  runProgressiveSpeechTurn,
} from "../services/voiceTurnStream.js";

const MAX_TRANSCRIPT_CHARS = 16000;

function finishDelivery(completed) {
  if (completed) {
    finishAdvancedChatTurn(completed.prepared, completed.text, completed.userMessageId, completed.assistantMessageId);
  }
}

function markInterruptedDelivery(req) {
  const previous = req.body?.previousInterruptedTurn;
  if (!previous || !["interrupted", "aborted"].includes(previous.status) || !previous.turnId) return;
  try {
    voiceDeliveryStore.setStatus({
      turnId: previous.turnId,
      ownerId: req.voiceAudioOwnerId ?? null,
      status: previous.status,
    });
  } catch {
    /* interruption bookkeeping must never block the current turn */
  }
}

function validateDeliveryRequest(body) {
  if (body?.deliveryTracking !== true) return null;
  if (typeof body.turnId !== "string" || !body.turnId.trim()
      || body.turnId !== body.turnId.trim() || body.turnId.length > 200) {
    return "deliveryTracking requires a turnId of at most 200 characters.";
  }
  return null;
}

export function requireTrackedVoiceTurn(req, res, next) {
  if (req.body?.deliveryTracking !== true) {
    return res.status(400).json({ error: "Voice turns require deliveryTracking:true and a stable turnId." });
  }
  const error = validateDeliveryRequest(req.body);
  if (error) return res.status(400).json({ error });
  return next();
}

function normalizeTranscript(value, body = {}) {
  if (body.transcriptFinal === false || body.transcriptStatus === "interim") {
    return { error: "Only finalized transcripts can be submitted as voice turns." };
  }
  if (body.transcriptStatus != null && body.transcriptStatus !== "final") {
    return { error: "transcriptStatus must be final." };
  }
  if (value != null && typeof value !== "string") {
    return { error: "transcript must be a string." };
  }
  const transcript = String(value || "").trim();
  if (!transcript) {
    return { error: "transcript is required." };
  }
  if (transcript.length > MAX_TRANSCRIPT_CHARS) {
    return { error: `transcript must be ${MAX_TRANSCRIPT_CHARS} characters or fewer.` };
  }
  return { transcript };
}

function messagesForTurn(_body, transcript) {
  return [{ role: "user", content: transcript }];
}

// The phone voice layer's only door into the brain.
// Steps the same per-user VAD as text chat, runs the same user-context layers and reply-length strategy, then speaks with that mood.
// The live turn stores its user line and reply in chat_messages. It does not accept a voice-profile override.
// stream:true evolves that same turn into sentence audio. Any other request keeps the JSON body.
export async function voiceTurnHandler(req, res, next) {
  const deliveryError = validateDeliveryRequest(req.body);
  if (deliveryError) return res.status(400).json({ error: deliveryError });
  if (req.body?.deliveryTracking === true
      && voiceDeliveryStore.hasTurn(req.body.turnId, req.voiceAudioOwnerId ?? null)) {
    return res.status(409).json({
      error: "This voice turn has already been accepted.",
      turnId: req.body.turnId,
      duplicate: true,
    });
  }
  if (isVoiceTurnStreamRequested(req.body)) {
    return handleStreamingVoiceTurn(req, res, next);
  }
  const voiceTurnStartedAt = voiceMonotonicNow();
  const voiceTurnTurnId = req.body?.turnId ?? null;
  try {
    const normalized = normalizeTranscript(req.body?.transcript, req.body);
    if (normalized.error) {
      return res.status(400).json({ error: normalized.error });
    }
    if (Array.isArray(req.body?.messages) && req.body.messages.some((message) => (
      String(message?.role || "").trim().toLowerCase() === "system"
    ))) {
      return res.status(400).json({ error: "Voice turns cannot include caller-supplied system-role messages." });
    }
    const interruption = buildVoiceInterruptionContext(req.body?.previousInterruptedTurn, normalized.transcript);
    if (interruption.error) return res.status(400).json({ error: interruption.error });
    markInterruptedDelivery(req);
    const abortController = new AbortController();
    const abortForDisconnect = () => {
      if (res.writableEnded || abortController.signal.aborted) return;
      abortController.abort(new Error("Voice client disconnected."));
    };
    res.on?.("close", abortForDisconnect);
    req.on?.("aborted", abortForDisconnect);
    req.turnAbortSignal = abortController.signal;

    const chatBody = {
      personalityId: req.body?.personalityId,
      messages: messagesForTurn(req.body, normalized.transcript),
      timeZone: req.body?.timeZone,
      turnId: req.body?.turnId,
      visionFrames: req.body?.visionFrames,
      interactionMode: req.body?.interactionMode,
    };
    if (req.body?.temperature !== undefined) {
      chatBody.temperature = req.body.temperature;
    }

    let chatStatus = 200;
    let chatPayload = null;
    let forwarded = null;
    const chatRes = {
      status(code) {
        chatStatus = code;
        return chatRes;
      },
      json(payload) {
        chatPayload = payload;
        return chatRes;
      },
    };

    let preparedTurn = null;
    const internalStartedAt = voiceMonotonicNow();
    let internalOutcome = "success";
    let internalDurationMs = 0;
    try {
      await internalChatHandler({
        body: chatBody,
        advanceMood: true,
        moodUserId: req.voiceAudioOwnerId ?? null,
        isVoiceTurn: true,
        turnAbortSignal: req.turnAbortSignal,
        voiceInterruptionContext: interruption.context,
        deferChatPersistence: true,
        onPrepared: (prepared) => {
          preparedTurn = prepared;
          if (req.body?.deliveryTracking !== true) return true;
          return voiceDeliveryStore.start({
            turnId: req.body.turnId,
            ownerId: req.voiceAudioOwnerId ?? null,
            prepared,
          });
        },
        llmTiming: (payload) => {
          try {
            emitVoiceStage({ ...payload, turnId: voiceTurnTurnId });
          } catch {
            /* telemetry must never break the turn */
          }
        },
      }, chatRes, (error) => {
        forwarded = error;
      });
      internalDurationMs = voiceMonotonicNow() - internalStartedAt;
    } catch (error) {
      internalDurationMs = voiceMonotonicNow() - internalStartedAt;
      internalOutcome = "failure";
      throw error;
    }
    try {
      emitVoiceStage({
        event: "voice.stage",
        turnId: voiceTurnTurnId,
        stage: "internal_chat",
        durationMs: internalDurationMs,
        outcome: internalOutcome,
      });
    } catch {
      /* telemetry must never break the turn */
    }
    if (req.turnAbortSignal?.aborted) return;
    if (forwarded) {
      return next(forwarded);
    }
    if (chatStatus !== 200) {
      return res.status(chatStatus).json(chatPayload || { error: "Voice turn failed." });
    }

    const text = String(chatPayload?.text || "").trim();
    if (!text) {
      return res.status(502).json({ error: "The model returned an empty reply." });
    }
    if (req.body?.deliveryTracking === true) {
      voiceDeliveryStore.recordGeneratedText({
        turnId: req.body.turnId,
        ownerId: req.voiceAudioOwnerId ?? null,
        text,
      });
    }

    const storedPersonality = req.authorizedVoicePersonality || getPersonalityById(Number(chatPayload.personalityId));
    if (!storedPersonality) {
      return res.status(404).json({ error: "Personality not found." });
    }
    const personality = chatPayload.moodState
      ? { ...storedPersonality, moodState: chatPayload.moodState, mood: chatPayload.moodLabel || storedPersonality.mood }
      : storedPersonality;

    const voiceProfile = sanitizeVoiceProfile(personality.voiceProfile, personality.voiceProfile);
    let audio;
    const ttsStartedAt = voiceMonotonicNow();
    let ttsOutcome = "success";
    let ttsDurationMs = 0;
    try {
      audio = await generateSpeechAudio({
        personality,
        text,
        voiceProfile,
        userId: req.voiceAudioOwnerId ?? null,
        signal: req.turnAbortSignal,
      });
      ttsDurationMs = voiceMonotonicNow() - ttsStartedAt;
    } catch (error) {
      ttsOutcome = "failure";
      ttsDurationMs = voiceMonotonicNow() - ttsStartedAt;
      const status = Number(error?.statusCode || error?.status);
      if (Number.isInteger(status) && status >= 400 && status < 600) {
        if (req.body?.deliveryTracking === true) {
          voiceDeliveryStore.setStatus({
            turnId: req.body.turnId,
            ownerId: req.voiceAudioOwnerId ?? null,
            status: "failed",
          });
        }
        return res.status(status).json({
          error: error.message || "Speech generation failed.",
        });
      }
      throw error;
    }
    try {
      emitVoiceStage({
        event: "voice.stage",
        turnId: voiceTurnTurnId,
        stage: "tts",
        durationMs: ttsDurationMs,
        outcome: audio?.buffer?.length > 0 ? ttsOutcome : "failure",
      });
    } catch {
      /* telemetry must never break the turn */
    }

    if (!audio?.buffer || audio.buffer.length === 0) {
      if (req.body?.deliveryTracking === true) {
        voiceDeliveryStore.setStatus({
          turnId: req.body.turnId,
          ownerId: req.voiceAudioOwnerId ?? null,
          status: "failed",
          reason: "Speech generation returned no audio.",
          stage: "tts",
        });
      }
      return res.status(502).json({ error: "Speech generation returned no audio." });
    }

    const storeStartedAt = voiceMonotonicNow();
    const id = storeVoiceAudio({
      buffer: audio.buffer,
      contentType: audio.contentType,
      ownerId: req.voiceAudioOwnerId ?? null,
    });
    if (req.body?.deliveryTracking === true) {
      const delivery = { turnId: req.body.turnId, ownerId: req.voiceAudioOwnerId ?? null };
      voiceDeliveryStore.addSegment({ ...delivery, index: 0, text });
      finishDelivery(voiceDeliveryStore.generationComplete({ ...delivery, text }));
    } else {
      if (req.turnAbortSignal?.aborted) return;
      persistAdvancedChatTurn(preparedTurn, text);
      canonicalTurnStore.transition({
        turnId: preparedTurn?.canonicalTurn?.turn?.turnId,
        ownerId: preparedTurn?.moodUserId ?? null,
        nextState: "completed",
        deliveryLifecycle: "completed",
      });
    }
    try {
      emitVoiceStage({
        event: "voice.stage",
        turnId: voiceTurnTurnId,
        stage: "audio_store",
        durationMs: voiceMonotonicNow() - storeStartedAt,
        outcome: "success",
      });
    } catch {
      /* telemetry must never break the turn */
    }

    const voiceTurnDurationMs = voiceMonotonicNow() - voiceTurnStartedAt;
    try {
      emitVoiceStage({
        event: "voice.stage",
        turnId: voiceTurnTurnId,
        stage: "voice_turn",
        durationMs: voiceTurnDurationMs,
        outcome: "success",
      });
    } catch {
      /* telemetry must never break the turn */
    }

    return res.json({
      text,
      audioUrl: req.voiceAudioOwnerId ? `/voice-audio/${id}` : `/api/internal/voice-audio/${id}`,
      contentType: audio.contentType || "application/octet-stream",
      personalityId: chatPayload.personalityId,
      personalityName: chatPayload.personalityName,
      model: chatPayload.model || null,
      moodState: chatPayload.moodState || null,
      moodLabel: chatPayload.moodLabel || null,
      emotionFrame: audio?.telemetry?.emotionFrame || null,
    });
  } catch (error) {
    if (req.body?.deliveryTracking === true && req.body.turnId) {
      try {
        voiceDeliveryStore.setStatus({
          turnId: req.body.turnId,
          ownerId: req.voiceAudioOwnerId ?? null,
          status: "failed",
        });
      } catch {
        /* terminal bookkeeping must never mask the original failure */
      }
    }
    try {
      emitVoiceStage({
        event: "voice.stage",
        turnId: voiceTurnTurnId,
        stage: "voice_turn",
        durationMs: voiceMonotonicNow() - voiceTurnStartedAt,
        outcome: "failure",
      });
    } catch {
      /* telemetry must never break the turn */
    }
    return next(error);
  }
}

export function legacyVoiceTurnHandler(req, res, next) {
  if (process.env.VOXIS_ENABLE_LEGACY_UNTRACKED_VOICE_TURNS !== "true") {
    return res.status(404).json({ error: "Legacy untracked voice turns are disabled." });
  }
  return voiceTurnHandler(req, res, next);
}

async function handleStreamingVoiceTurn(req, res, next) {
  const voiceTurnStartedAt = voiceMonotonicNow();
  const turnId = String(req.body?.turnId || "").trim()
    || `voice-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 10)}`;
  let settled = false;
  const abortController = new AbortController();
  const onClientGone = () => {
    if (!settled && !res.writableEnded && !abortController.signal.aborted) {
      abortController.abort(new Error("Voice client disconnected."));
    }
  };
  res.on?.("close", onClientGone);
  req.on?.("aborted", onClientGone);
  req.turnAbortSignal = abortController.signal;
  let performanceTracker = null;
  let tracking = false;
  try {
    const normalized = normalizeTranscript(req.body?.transcript, req.body);
    if (normalized.error) {
      return res.status(400).json({ error: normalized.error });
    }
    if (Array.isArray(req.body?.messages) && req.body.messages.some((message) => (
      String(message?.role || "").trim().toLowerCase() === "system"
    ))) {
      return res.status(400).json({ error: "Voice turns cannot include caller-supplied system-role messages." });
    }
    const interruption = buildVoiceInterruptionContext(req.body?.previousInterruptedTurn, normalized.transcript);
    if (interruption.error) return res.status(400).json({ error: interruption.error });
    markInterruptedDelivery(req);

    const chatBody = {
      personalityId: req.body?.personalityId,
      messages: messagesForTurn(req.body, normalized.transcript),
      timeZone: req.body?.timeZone,
      turnId,
      visionFrames: req.body?.visionFrames,
      interactionMode: req.body?.interactionMode,
    };
    if (req.body?.temperature !== undefined) {
      chatBody.temperature = req.body.temperature;
    }

    const prepared = await prepareInternalChatTurn({
      body: chatBody,
      advanceMood: true,
      moodUserId: req.voiceAudioOwnerId ?? null,
      isVoiceTurn: true,
      voiceInterruptionContext: interruption.context,
    });
    performanceTracker = prepared.performanceTracker || null;
    if (!prepared.ok) {
      return res.status(prepared.status).json({ error: prepared.error });
    }

    const storedPersonality = req.authorizedVoicePersonality || prepared.personality;
    const personality = prepared.moodState
      ? {
        ...storedPersonality,
        moodState: prepared.moodState,
        mood: prepared.moodLabel || storedPersonality.mood,
      }
      : storedPersonality;
    const voiceProfile = sanitizeVoiceProfile(personality.voiceProfile, personality.voiceProfile);
    tracking = req.body?.deliveryTracking === true;
    const delivery = { turnId, ownerId: req.voiceAudioOwnerId ?? null };
    if (tracking && voiceDeliveryStore.start({ ...delivery, prepared }) === false) {
      return res.status(409).json({ error: "This voice turn has already been accepted.", turnId, duplicate: true });
    }
    const canonicalStart = canonicalTurnStore.transition({
      turnId,
      ownerId: delivery.ownerId,
      nextState: "generating",
    });
    if (!canonicalStart.ok) return res.status(canonicalStart.statusCode || 409).json({ error: canonicalStart.error });
    if (tracking) {
      refreshCanonicalVoiceHistory(prepared);
    }

    res.status(200);
    res.setHeader("Content-Type", VOICE_TURN_STREAM_MEDIA_TYPE);
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.setHeader("X-Voxis-Voice-Stream", "1");
    if (typeof res.flushHeaders === "function") {
      res.flushHeaders();
    }
    try {
      res.socket?.setNoDelay?.(true);
    } catch {
      /* a missing socket must not block the turn */
    }

    const writeEvent = createNdjsonResponseWriter(res);
    const segmentTexts = new Map();
    // TEMPORARY Gateway Fish rate-limit workaround: on Gateway Fish TTS, batch
    // sentence packets into one TTS request per reply. See voiceTurnStream.js
    // (FISH_TTS_BATCH flag). Everything else keeps per-sentence packets.
    const batchSpeech = isFishTtsBatchEnabled() && isGatewayFishTts(voiceProfile, personality);
    const generate = async (messages, onToken, options) => {
      const onTimedToken = async (...args) => {
        performanceTracker?.markFirstToken();
        return onToken(...args);
      };
      const generationOptions = {
        ...options,
        turnPerformance: performanceTracker,
      };
      if (prepared.safetyReply) {
        await onTimedToken(prepared.safetyReply);
        return { reply: prepared.safetyReply, model: null };
      }
      if (!prepared.requiresBufferedFinalize) {
        return generateChatCompletionStreamWithMeta(messages, onTimedToken, generationOptions);
      }
      const generation = await generateChatCompletionStreamWithMeta(messages, () => {}, generationOptions);
      const reply = await finalizeInternalVoiceReply(prepared, generation.reply);
      if (reply) await onTimedToken(reply);
      return { ...generation, reply };
    };
    const result = await runProgressiveSpeechTurn({
      turnId,
      prepared,
      batchSpeech,
      emitTextDelta: tracking,
      generate,
      signal: abortController.signal,
      writeEvent: async (event) => {
        if (tracking && event.event === "text_segment") {
          segmentTexts.set(event.payload.index, event.payload.text);
        }
        if (tracking && event.event === "audio_segment") {
          voiceDeliveryStore.addSegment({
            ...delivery,
            index: event.payload.index,
            text: segmentTexts.get(event.payload.index),
          });
        }
        await writeEvent(event);
      },
      synthesize: (text, context) => generateSpeechAudio({
        personality,
        text,
        voiceProfile,
        userId: req.voiceAudioOwnerId ?? null,
        signal: context?.signal || null,
        recentSfxTags: context?.recentSfxTags || [],
      }),
      persist: tracking
        ? (_prepared, text) => finishDelivery(voiceDeliveryStore.generationComplete({ ...delivery, text }))
        : persistAdvancedChatTurn,
      emitStage: (payload) => {
        try {
          emitVoiceStage(payload);
        } catch {
          /* telemetry must never break the turn */
        }
      },
    });
    if (tracking && result?.generatedText) {
      voiceDeliveryStore.recordGeneratedText({ ...delivery, text: result.generatedText });
    }
    if (tracking && result?.status !== "complete") {
      const generationStatus = result?.status === "cancelled"
        ? result.reason === "aborted" ? "aborted" : "cancelled"
        : "failed";
      const lifecycle = resolveDeliveryLifecycle({
        generationStatus,
        reason: result?.reason,
      });
      const terminalStatus = lifecycle.deliveryStatus;
      voiceDeliveryStore.setStatus({
        ...delivery,
        status: terminalStatus,
        reason: result?.error?.message || result?.failureReason || result?.reason || terminalStatus,
        stage: result?.error?.stageName || result?.failureStage || null,
      });
    }
    if (!tracking) {
      const terminalState = result?.status === "complete"
        ? "completed"
        : result?.status === "cancelled" ? "aborted" : "failed";
      canonicalTurnStore.transition({
        turnId,
        ownerId: delivery.ownerId,
        nextState: terminalState,
        deliveryLifecycle: terminalState === "completed" ? "completed" : terminalState === "aborted" ? "cancelled" : "failed",
        reason: result?.reason || terminalState,
      });
    }
    const performanceOutcome = result?.status === "complete"
      ? "success"
      : (result?.status || "success");
    try {
      performanceTracker?.recordVoicePipeline?.({
        batchSpeech,
        ttsEngine: resolveSpeechEngine(voiceProfile, personality),
        model: result?.model || null,
        segmentCount: result?.deliveredSegments ?? 0,
        cancelReason: result?.reason || result?.failureReason || null,
        ...(result?.timing || {}),
      });
    } catch {
      /* telemetry must never break the turn */
    }
    performanceTracker?.report(performanceOutcome);
    settled = true;
    try {
      emitVoiceStage({
        event: "voice.stage",
        turnId,
        stage: "voice_turn",
        durationMs: voiceMonotonicNow() - voiceTurnStartedAt,
        outcome: result?.status === "complete" ? "success" : (result?.status || "failure"),
      });
    } catch {
      /* telemetry must never break the turn */
    }
    if (!res.writableEnded && typeof res.end === "function") {
      res.end();
    }
    return undefined;
  } catch (error) {
    const turnAborted = abortController.signal.aborted || error?.name === "AbortError" || error?.isAbort;
    if (!tracking) {
      canonicalTurnStore.transition({
        turnId,
        ownerId: req.voiceAudioOwnerId ?? null,
        nextState: turnAborted ? "aborted" : "failed",
        deliveryLifecycle: turnAborted ? "cancelled" : "failed",
        reason: turnAborted ? "client_disconnected" : (error?.message || "turn_failed"),
      });
    }
    performanceTracker?.report(turnAborted ? "aborted" : "failure");
    if (req.body?.deliveryTracking === true) {
      try {
        voiceDeliveryStore.setStatus({ turnId, ownerId: req.voiceAudioOwnerId ?? null, status: turnAborted ? "aborted" : "failed" });
      } catch {
        /* terminal bookkeeping must never mask the original failure */
      }
    }
    settled = true;
    try {
      emitVoiceStage({
        event: "voice.stage",
        turnId,
        stage: "voice_turn",
        durationMs: voiceMonotonicNow() - voiceTurnStartedAt,
        outcome: "failure",
      });
    } catch {
      /* telemetry must never break the turn */
    }
    if (!res.headersSent) {
      return next(error);
    }
    try {
      if (!res.writableEnded && typeof res.end === "function") {
        res.end();
      }
    } catch {
      /* the client already left */
    }
    return undefined;
  }
}

export function voiceDeliveryAckHandler(req, res, next) {
  try {
    const turnId = req.body?.turnId;
    const index = req.body?.index;
    if (typeof turnId !== "string" || !turnId.trim() || turnId.length > 200 || !Number.isInteger(index) || index < 0) {
      return res.status(400).json({ error: "A valid turnId and segment index are required." });
    }
    const result = voiceDeliveryStore.acknowledge({ turnId, index, ownerId: req.voiceAudioOwnerId ?? null });
    if (result.error) return res.status(result.status).json({ error: result.error });
    finishDelivery(result.completed);
    return res.json({ ok: true });
  } catch (error) {
    return next(error);
  }
}

export function authenticatedVoiceDeliveryAckHandler(req, res, next) {
  const actor = getAuthenticatedActor(req);
  if (!actor) return res.status(401).json({ error: "Authentication required." });
  req.voiceAudioOwnerId = actor.localUserId;
  return voiceDeliveryAckHandler(req, res, next);
}

// User-facing adapter for browser and first-party clients.
// The owner id selects personality_user_mood for the step and the spoken reply.
export async function authenticatedVoiceTurnHandler(req, res, next) {
  const actor = getAuthenticatedActor(req);
  const personality = resolveOwnedPersona(req, res, req.body?.personalityId);
  if (!actor || !personality) return;

  req.authorizedVoicePersonality = personality;
  req.voiceAudioOwnerId = actor.localUserId;
  return voiceTurnHandler(req, res, next);
}

export function voiceAudioHandler(req, res) {
  const clip = readVoiceAudio(req.params?.id);
  if (!clip) {
    return res.status(404).json({ error: "Voice audio not found." });
  }

  res.setHeader("Content-Type", clip.contentType);
  res.setHeader("Content-Length", String(clip.buffer.length));
  res.setHeader("Cache-Control", "no-store");
  return res.send(clip.buffer);
}

export function authenticatedVoiceAudioHandler(req, res) {
  const actor = getAuthenticatedActor(req);
  if (!actor) {
    return res.status(401).json({ error: "Authentication required." });
  }

  const clip = readVoiceAudio(req.params?.id, { ownerId: actor.localUserId });
  if (!clip) {
    return res.status(404).json({ error: "Voice audio not found." });
  }

  res.setHeader("Content-Type", clip.contentType);
  res.setHeader("Content-Length", String(clip.buffer.length));
  res.setHeader("Cache-Control", "no-store");
  return res.send(clip.buffer);
}
