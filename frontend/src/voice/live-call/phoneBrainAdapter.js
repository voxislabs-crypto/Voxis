// Compatibility seam for live-call turns. This adapter preserves the existing
// /voice-turn contract while isolating brain HTTP and temporary audio retrieval
// from ChatWindow. It does not alter chat orchestration or expressive TTS.
// A stream:true body asks for sentence audio. A JSON response still plays as one clip.

import { emitVoiceStage, voiceMonotonicNow } from "./voiceTelemetry.js";
import { getLocalTimeZone } from "../../lib/localTimeZone.js";
import {
  VOICE_TURN_QUEUE_CAPACITY,
  createVoiceTurnEventReducer,
  parseVoiceTurnNdjsonLine,
  canonicalPcmWav,
} from "./voiceTurnStreamContract.js";
import { playableAudioBlob } from "../playableWav.js";

function decodeBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function abortError() {
  const error = new Error("Voice turn aborted.");
  error.name = "AbortError";
  return error;
}

const SERVER_TIMING_FIELDS = [
  "llmDispatchOffsetMs",
  "firstTokenOffsetMs",
  "firstSpeechSegmentOffsetMs",
  "firstTtsDispatchOffsetMs",
  "firstTtsCompleteOffsetMs",
  "firstAudioDeliveryOffsetMs",
  "turnCompleteOffsetMs",
];

function serverTimingEvent(turnId, completion) {
  const timing = completion?.timing;
  if (!timing || typeof timing !== "object") {
    return null;
  }
  const serverTiming = {};
  for (const key of SERVER_TIMING_FIELDS) {
    const value = Number(timing[key]);
    if (Number.isFinite(value)) {
      serverTiming[key] = Math.round(Math.max(0, value));
    }
  }
  if (!Object.keys(serverTiming).length) {
    return null;
  }
  const gaps = Array.isArray(timing.segmentGapMs)
    ? timing.segmentGapMs
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value))
      .slice(0, 8)
      .map((value) => Math.round(Math.max(0, value)))
    : [];
  if (gaps.length) {
    serverTiming.segmentGapMs = gaps;
  }
  const model = typeof completion.model === "string" && /^[A-Za-z0-9._:/-]{1,120}$/.test(completion.model)
    ? completion.model
    : null;
  const segmentCount = Number.isInteger(completion.segmentCount) ? completion.segmentCount : null;
  return {
    event: "voice.stage",
    turnId,
    stage: "server.timing",
    durationMs: serverTiming.turnCompleteOffsetMs ?? 0,
    outcome: "success",
    clock: "server-monotonic-offset",
    segmentCount,
    model,
    serverTiming,
  };
}

export function createPhoneBrainAdapter({
  authFetch,
  getPersonalityId,
  getVisionFrames,
  onUserTurn,
  onAudioSegment,
  onStreamComplete,
  onStreamStop,
  waitForPlaybackRoom,
  deliveryTracking = false,
  onDeliveryError,
  onSegmentAcknowledged,
  emitStage = (event) => emitVoiceStage(event),
  queueCapacity = VOICE_TURN_QUEUE_CAPACITY,
} = {}) {
  if (typeof authFetch !== "function") {
    throw new TypeError("phone brain adapter requires authFetch.");
  }

  let activeController = null;
  let requestToken = 0;
  let deliveryQueue = Promise.resolve();
  let deliveryError = null;

  function emitStageEvent(event) {
    try {
      const timestampedEvent = Number.isFinite(event?.timestampMs)
        ? event
        : { ...event, timestampMs: voiceMonotonicNow() };
      emitStage?.(timestampedEvent);
    } catch {
      /* telemetry must never break the turn */
    }
  }

  async function readNdjson(response, {
    signal,
    turnId,
    myToken,
    beginSpeaking,
    onTextDelta,
    turnStartedAt,
    turnAcceptedAt,
  }) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const reduce = createVoiceTurnEventReducer(turnId);
    let buffer = "";
    let startedSpeaking = false;
    let completion = null;
    const segmentTexts = new Map();

    const handleLine = async (line) => {
      const event = parseVoiceTurnNdjsonLine(line);
      if (!event) {
        return;
      }
      if (myToken !== requestToken) {
        return;
      }
      const decision = reduce(event);
      if (!decision.accept) {
        return;
      }
      if (event.event === "text_delta") {
        onTextDelta?.(event.payload.text);
      }
      if (event.event === "text_segment") {
        segmentTexts.set(event.payload.index, event.payload.text);
      }
      if (event.event === "audio_segment") {
        const bytes = canonicalPcmWav(decodeBase64(event.payload.audioBase64));
        const type = event.payload.contentType || "audio/wav";
        const url = URL.createObjectURL(new Blob([bytes], { type }));
        const receivedAt = voiceMonotonicNow();
        emitStageEvent({
          event: "voice.stage",
          turnId,
          stage: "client.receipt",
          durationMs: receivedAt - turnStartedAt,
          sinceTurnAcceptedMs: receivedAt - turnAcceptedAt,
          timestampMs: receivedAt,
          outcome: "success",
          segmentId: event.segmentId ?? null,
          segmentIndex: event.payload.index,
        });
        const accepted = onAudioSegment?.({
          url,
          turnId,
          segmentId: event.segmentId ?? null,
          index: event.payload.index,
          text: segmentTexts.get(event.payload.index),
          contentType: type,
          sfxTimeline: Array.isArray(event.payload.sfxTimeline) ? event.payload.sfxTimeline : [],
        });
        if (accepted === false) {
          if (typeof URL.revokeObjectURL === "function") {
            URL.revokeObjectURL(url);
          }
          // A generated segment that the playback queue rejects is not
          // delivered. Stop the stream so the server can terminalize the
          // tracked turn instead of leaving it pending without an ack.
          onStreamStop?.(turnId);
          throw abortError();
        }
        if (!startedSpeaking) {
          startedSpeaking = true;
          const speaking = beginSpeaking?.();
          if (speaking === false) {
            throw abortError();
          }
        }
      }
      if (event.event === "turn_complete") {
        completion = event.payload || {};
        onStreamComplete?.(turnId);
      }
      if (event.event === "error") {
        onStreamStop?.(turnId);
        throw new Error(event.payload?.message || "Voice turn failed.");
      }
      if (event.event === "cancelled") {
        onStreamStop?.(turnId);
        throw abortError();
      }
    };

    try {
      while (true) {
        if (signal?.aborted || myToken !== requestToken) {
          throw abortError();
        }
        if (typeof waitForPlaybackRoom === "function") {
          await waitForPlaybackRoom(queueCapacity);
        }
        if (signal?.aborted || myToken !== requestToken) {
          throw abortError();
        }
        const { value, done } = await reader.read();
        buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          if (typeof waitForPlaybackRoom === "function") {
            await waitForPlaybackRoom(queueCapacity);
          }
          if (signal?.aborted || myToken !== requestToken) {
            throw abortError();
          }
          await handleLine(line);
        }
        if (done) {
          if (buffer.trim()) {
            await handleLine(buffer);
          }
          break;
        }
      }
      if (signal?.aborted || myToken !== requestToken) {
        throw abortError();
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        /* already closed */
      }
    }
    return completion;
  }

  async function executeVoiceTurn({
    transcript,
    messages,
    turnId,
    acceptedAt,
    beginSpeaking,
    onTextDelta,
    previousInterruptedTurn,
  } = {}) {
    const turnIdValue = turnId ?? null;
    const startedAt = voiceMonotonicNow();
    const turnAcceptedAt = Number.isFinite(acceptedAt) ? acceptedAt : startedAt;
    const myToken = ++requestToken;
    const controller = new AbortController();
    activeController = controller;
    emitStageEvent({
      event: "voice.stage",
      turnId: turnIdValue,
      stage: "brain_turn.start",
      durationMs: 0,
      outcome: "success",
    });

    try {
      await deliveryQueue;
      if (deliveryError) throw deliveryError;
      if (controller.signal.aborted || myToken !== requestToken) throw abortError();
      const spoken = String(transcript || "").trim();
      const personalityId = getPersonalityId?.();

      if (spoken) {
        onUserTurn?.({ personalityId, userText: spoken });
      }

      const requestBody = {
        personalityId,
        transcript,
        messages,
        stream: true,
        timeZone: getLocalTimeZone(),
      };
      if (deliveryTracking) requestBody.deliveryTracking = true;
      if (previousInterruptedTurn) requestBody.previousInterruptedTurn = previousInterruptedTurn;
      const visionFrames = getVisionFrames?.();
      if (Array.isArray(visionFrames) && visionFrames.length > 0) {
        requestBody.visionFrames = visionFrames;
      }
      if (turnIdValue) {
        requestBody.turnId = turnIdValue;
      }
      const response = await authFetch("/voice-turn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });
      const contentType = String(response.headers?.get?.("content-type") || "");
      if (contentType.includes("application/x-ndjson") && response.body?.getReader) {
        if (!response.ok) {
          throw new Error("Voice turn failed.");
        }
        const completion = await readNdjson(response, {
          signal: controller.signal,
          turnId: turnIdValue,
          myToken,
          beginSpeaking,
          onTextDelta,
          turnStartedAt: startedAt,
          turnAcceptedAt,
        });
        if (!completion) {
          throw new Error("Voice turn ended before the reply was finished.");
        }
        const serverTiming = serverTimingEvent(turnIdValue, completion);
        if (serverTiming) {
          emitStageEvent(serverTiming);
        }
        emitStageEvent({
          event: "voice.stage",
          turnId: turnIdValue,
          stage: "brain_turn.end",
          durationMs: voiceMonotonicNow() - startedAt,
          outcome: "success",
        });
        return {
          text: completion.text || "",
          moodState: completion.moodState || null,
          moodLabel: completion.moodLabel || null,
          emotionFrame: completion.emotionFrame || null,
          streamed: true,
        };
      }

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload?.error || "Voice turn failed.");
      }

      if (payload.audioUrl) {
        const retrievalStartedAt = voiceMonotonicNow();
        const audioResponse = await authFetch(payload.audioUrl);
        if (!audioResponse.ok) {
          throw new Error("Voice audio could not be retrieved.");
        }
        const audioBlob = await playableAudioBlob(await audioResponse.blob());
        payload.audioUrl = URL.createObjectURL(audioBlob);
        emitStageEvent({
          event: "voice.stage",
          turnId: turnIdValue,
          stage: "audio_retrieval",
          durationMs: voiceMonotonicNow() - retrievalStartedAt,
          outcome: "success",
        });
      }

      emitStageEvent({
        event: "voice.stage",
        turnId: turnIdValue,
        stage: "brain_turn.end",
        durationMs: voiceMonotonicNow() - startedAt,
        outcome: "success",
      });
      return payload;
    } catch (error) {
      const cancelled = error?.name === "AbortError";
      if (cancelled && !controller.signal.aborted) {
        controller.abort(error);
      }
      emitStageEvent({
        event: "voice.stage",
        turnId: turnIdValue,
        stage: "brain_turn.end",
        durationMs: voiceMonotonicNow() - startedAt,
        outcome: cancelled ? "cancelled" : "failure",
      });
      throw error;
    } finally {
      if (activeController === controller) {
        activeController = null;
      }
    }
  }

  executeVoiceTurn.abort = (reason = "aborted") => {
    requestToken += 1;
    activeController?.abort(reason);
  };
  executeVoiceTurn.acknowledgeSegment = (segment) => {
    const { turnId, index } = segment;
    deliveryQueue = deliveryQueue.then(async () => {
      if (deliveryError) return;
      const response = await authFetch("/voice-turn/delivery", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ turnId, index }),
        keepalive: true,
      });
      if (!response.ok) {
        throw new Error("Could not save live-call playback history.");
      }
      onSegmentAcknowledged?.(segment);
    }).catch((error) => {
      deliveryError = error;
      onDeliveryError?.(error);
    });
    return deliveryQueue;
  };
  return executeVoiceTurn;
}
