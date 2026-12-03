import { getPersonalityById } from "../models/personalityModel.js";
import { generateSpeechAudio, isGatewayFishTts } from "../services/ttsService.js";
import { sanitizeVoiceProfile } from "../services/voiceProfileSanitizer.js";
import { finishAdvancedChatTurn, internalChatHandler, persistAdvancedChatTurn, prepareInternalChatTurn } from "./internalChatController.js";
import { voiceDeliveryStore } from "../models/voiceDeliveryModel.js";
import { buildVoiceInterruptionContext } from "../services/voiceInterruptedTurn.js";
import { emitVoiceStage, voiceMonotonicNow } from "../../frontend/src/voice/live-call/voiceTelemetry.js";
import { VOICE_TURN_STREAM_MEDIA_TYPE } from "../../frontend/src/voice/live-call/voiceTurnStreamContract.js";
import { readVoiceAudio, storeVoiceAudio } from "../services/voiceAudioStore.js";
import { getAuthenticatedActor, resolveOwnedPersona } from "../gatekeeper/authorization.js";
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

function validateDeliveryRequest(body) {
  if (body?.deliveryTracking !== true) return null;
  if (typeof body.turnId !== "string" || !body.turnId.trim()
      || body.turnId !== body.turnId.trim() || body.turnId.length > 200) {
    return "deliveryTracking requires a turnId of at most 200 characters.";
  }
  return null;
}

function normalizeTranscript(value) {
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

function messagesForTurn(body, transcript) {
  const prior = Array.isArray(body?.messages) ? body.messages : [];
  const last = prior[prior.length - 1];
  const alreadyThere = String(last?.role || "").toLowerCase() === "user"
    && String(last?.content || "").trim() === transcript;
  if (alreadyThere) {
    return prior;
  }
  return [...prior, { role: "user", content: transcript }];
}

// The phone voice layer's only door into the brain.
// Steps the same per-user VAD as text chat, runs the same user-context layers and reply-length strategy, then speaks with that mood.
// The live turn stores its user line and reply in chat_messages. It does not accept a voice-profile override.
// stream:true evolves that same turn into sentence audio. Any other request keeps the JSON body.
export async function voiceTurnHandler(req, res, next) {
  const deliveryError = validateDeliveryRequest(req.body);
  if (deliveryError) return res.status(400).json({ error: deliveryError });
  if (isVoiceTurnStreamRequested(req.body)) {
    return handleStreamingVoiceTurn(req, res, next);
  }
  const voiceTurnStartedAt = voiceMonotonicNow();
  const voiceTurnTurnId = req.body?.turnId ?? null;
  try {
    const normalized = normalizeTranscript(req.body?.transcript);
    if (normalized.error) {
      return res.status(400).json({ error: normalized.error });
    }
    const interruption = buildVoiceInterruptionContext(req.body?.previousInterruptedTurn, normalized.transcript);
    if (interruption.error) return res.status(400).json({ error: interruption.error });

    const chatBody = {
      personalityId: req.body?.personalityId,
      messages: messagesForTurn(req.body, normalized.transcript),
      visionFrames: req.body?.visionFrames,
      interactionMode: req.body?.interactionMode,
    };
    if (req.body?.temperature !== undefined) {
      chatBody.temperature = req.body.temperature;
    }
    if (typeof req.body?.extraContext === "string") {
      chatBody.extraContext = req.body.extraContext;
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

    const internalStartedAt = voiceMonotonicNow();
    let internalOutcome = "success";
    let internalDurationMs = 0;
    try {
      await internalChatHandler({
        body: chatBody,
        advanceMood: true,
        moodUserId: req.voiceAudioOwnerId ?? null,
        isVoiceTurn: true,
        voiceInterruptionContext: interruption.context,
        deferChatPersistence: req.body?.deliveryTracking === true,
        onPrepared: req.body?.deliveryTracking === true
          ? (prepared) => voiceDeliveryStore.start({
            turnId: req.body.turnId,
            ownerId: req.voiceAudioOwnerId ?? null,
            prepared,
          })
          : undefined,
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
      });
      ttsDurationMs = voiceMonotonicNow() - ttsStartedAt;
    } catch (error) {
      ttsOutcome = "failure";
      ttsDurationMs = voiceMonotonicNow() - ttsStartedAt;
      const status = Number(error?.statusCode || error?.status);
      if (Number.isInteger(status) && status >= 400 && status < 600) {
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
        outcome: ttsOutcome,
      });
    } catch {
      /* telemetry must never break the turn */
    }

    if (!audio?.buffer || audio.buffer.length === 0) {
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

async function handleStreamingVoiceTurn(req, res, next) {
  const voiceTurnStartedAt = voiceMonotonicNow();
  const turnId = String(req.body?.turnId || "").trim()
    || `voice-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 10)}`;
  let settled = false;
  try {
    const normalized = normalizeTranscript(req.body?.transcript);
    if (normalized.error) {
      return res.status(400).json({ error: normalized.error });
    }
    const interruption = buildVoiceInterruptionContext(req.body?.previousInterruptedTurn, normalized.transcript);
    if (interruption.error) return res.status(400).json({ error: interruption.error });

    const chatBody = {
      personalityId: req.body?.personalityId,
      messages: messagesForTurn(req.body, normalized.transcript),
      turnId,
      visionFrames: req.body?.visionFrames,
      interactionMode: req.body?.interactionMode,
    };
    if (req.body?.temperature !== undefined) {
      chatBody.temperature = req.body.temperature;
    }
    if (typeof req.body?.extraContext === "string") {
      chatBody.extraContext = req.body.extraContext;
    }

    const prepared = await prepareInternalChatTurn({
      body: chatBody,
      advanceMood: true,
      moodUserId: req.voiceAudioOwnerId ?? null,
      isVoiceTurn: true,
      voiceInterruptionContext: interruption.context,
    });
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
    const tracking = req.body?.deliveryTracking === true;
    const delivery = { turnId, ownerId: req.voiceAudioOwnerId ?? null };
    if (tracking) voiceDeliveryStore.start({ ...delivery, prepared });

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

    const abortController = new AbortController();
    // req "close" already fired: Express read the JSON body before this handler.
    // The response close is the client disconnect, and it also fires after res.end().
    const onClientGone = () => {
      if (!settled && !res.writableEnded) {
        abortController.abort("client_disconnect");
      }
    };
    res.on?.("close", onClientGone);

    const writeEvent = createNdjsonResponseWriter(res);
    const segmentTexts = new Map();
    // TEMPORARY Gateway Fish rate-limit workaround: on Gateway Fish TTS, batch
    // sentence packets into one TTS request per reply. See voiceTurnStream.js
    // (FISH_TTS_BATCH flag). Everything else keeps per-sentence packets.
    const batchSpeech = isFishTtsBatchEnabled() && isGatewayFishTts(voiceProfile, personality);
    const result = await runProgressiveSpeechTurn({
      turnId,
      prepared,
      batchSpeech,
      emitTextDelta: tracking,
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
