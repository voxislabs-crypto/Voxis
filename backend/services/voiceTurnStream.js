import { generateChatCompletionStreamWithMeta } from "./llmService.js";
import { createSpeechSegmenter } from "./speechSegmenter.js";
import { voiceMonotonicNow } from "../../frontend/src/voice/live-call/voiceTelemetry.js";
import {
  VOICE_TURN_AUDIO_CONTRACT,
  VOICE_TURN_QUEUE_CAPACITY,
  createVoiceTurnStreamEvent,
  encodeVoiceTurnNdjson,
} from "../../frontend/src/voice/live-call/voiceTurnStreamContract.js";
import { createCanonicalResponse } from "../types/canonicalResponseContract.js";

export function isVoiceTurnStreamRequested(body) {
  const flag = String(process.env.VOICE_TURN_STREAM ?? "").trim().toLowerCase();
  if (flag === "false" || flag === "0" || flag === "off") {
    return false;
  }
  return body?.stream === true;
}

// ---------------------------------------------------------------------------
// TEMPORARY Gateway Fish TTS packet batching.
//
// Fish Audio `fish-audio/s3-pro` through the Vercel AI Gateway allows only
// 5 TTS requests per minute. A live-call reply split into one TTS call per
// sentence burns that budget after five sentences and kills the stream.
//
// When the active TTS provider for this turn is the Gateway Fish path
// (voiceTurnController -> `batchSpeech` = isFishTtsBatchEnabled() &&
// isGatewayFishTts(voiceProfile, personality)), we wait for the full reply
// and send it in ONE TTS request instead of one per
// sentence. Only the TTS request count changes: text_segment/audio_segment
// still fire, delivery acknowledgements (/voice-turn/delivery, one ack for the
// single segment index 0), interrupt reconciliation, cancellation, and
// turn-state are unchanged, and the single audio response can still be
// interrupted. Non-Gateway-Fish providers keep the per-sentence packet path.
//
// The batching decision lives in voiceTurnController.handleStreamingVoiceTurn;
// the implementation is `batchSpeech` here in runProgressiveSpeechTurn.
// Disable it when the rate limit is raised or the free period ends by setting
// env `FISH_TTS_BATCH=false` (also "0"/"off"/"no"); default is on. -----------
export const FISH_TTS_BATCH_ENV = "FISH_TTS_BATCH";

export function isFishTtsBatchEnabled(env = process.env) {
  const value = String(env?.[FISH_TTS_BATCH_ENV] ?? "").trim().toLowerCase();
  return !["0", "false", "off", "no"].includes(value);
}

export function describeAudioPayload(buffer, contentType) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  const described = {
    contentType: contentType || "application/octet-stream",
    encoding: "base64",
    audioBase64: bytes.toString("base64"),
    byteLength: bytes.length,
    independentlyPlayable: true,
    headerIncluded: true,
    sampleRate: null,
    channels: null,
    bitDepth: null,
  };
  if (bytes.length < 44 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") {
    return described;
  }

  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const chunkId = bytes.toString("ascii", offset, offset + 4);
    const chunkSize = bytes.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    if (chunkId === "fmt " && chunkStart + 16 <= bytes.length) {
      described.channels = bytes.readUInt16LE(chunkStart + 2);
      described.sampleRate = bytes.readUInt32LE(chunkStart + 4);
      described.bitDepth = bytes.readUInt16LE(chunkStart + 14);
      break;
    }
    const next = chunkStart + chunkSize + (chunkSize % 2);
    if (next <= offset) {
      break;
    }
    offset = next;
  }
  return described;
}

export function createNdjsonResponseWriter(res) {
  return async function writeEvent(event) {
    if (!res || res.writableEnded || res.destroyed) {
      const error = new Error("Voice turn stream closed.");
      error.isClientDisconnect = true;
      throw error;
    }
    const accepted = res.write(encodeVoiceTurnNdjson(event));
    if (accepted !== false) {
      return;
    }
    await new Promise((resolve, reject) => {
      const finish = (error) => {
        res.off?.("drain", onDrain);
        res.off?.("close", onClose);
        if (error) {
          reject(error);
          return;
        }
        resolve();
      };
      const onDrain = () => finish();
      const onClose = () => {
        const error = new Error("Voice turn stream closed.");
        error.isClientDisconnect = true;
        finish(error);
      };
      if (typeof res.once === "function") {
        res.once("drain", onDrain);
        res.once("close", onClose);
        return;
      }
      finish();
    });
  };
}

function abortReason(signal) {
  const reason = signal?.reason;
  if (["client_disconnect", "interrupted", "cancelled", "aborted"].includes(reason)) return reason;
  return "aborted";
}

function isAbortError(error, signal) {
  return Boolean(
    signal?.aborted
    || error?.name === "AbortError"
    || error?.isAbort
    || error?.isClientDisconnect,
  );
}

async function defaultGenerate(messages, onToken, options) {
  return generateChatCompletionStreamWithMeta(messages, onToken, options);
}

export async function runProgressiveSpeechTurn({
  turnId,
  prepared,
  signal = null,
  writeEvent,
  synthesize,
  persist,
  generate = defaultGenerate,
  monotonicNow = voiceMonotonicNow,
  emitStage = null,
  queueCapacity = VOICE_TURN_QUEUE_CAPACITY,
  emitTextDelta = false,
  batchSpeech = false,
} = {}) {
  const startedAt = monotonicNow();
  const offset = () => Math.round(monotonicNow() - startedAt);
  let sequence = 0;
  let segmentIndex = 0;
  let deliveredSegments = 0;
  let terminalSent = false;
  let stopReason = "";
  let failure = null;
  let generationDone = false;
  let emotionFrame = null;
  let generatedText = "";
  const textSegments = [];
  const audioSegments = [];
  const sfxTimeline = [];
  let llmDispatchAt = null;
  let firstTokenAt = null;
  let firstSegmentAt = null;
  let firstTtsDispatchAt = null;
  let firstTtsCompleteAt = null;
  let firstAudioAt = null;
  let lastAudioAt = null;
  const segmentGapMs = [];
  const pending = [];
  const slotWaiters = [];
  const idleWaiters = [];
  const segmenter = createSpeechSegmenter();
  let pumpTask = null;

  function stage(name, extra = {}) {
    try {
      emitStage?.({
        event: "voice.stage",
        turnId,
        stage: name,
        durationMs: offset(),
        outcome: extra.outcome || "success",
        segmentId: extra.segmentId ?? null,
        segmentIndex: Number.isInteger(extra.segmentIndex) ? extra.segmentIndex : null,
      });
    } catch {
      /* telemetry must never break the turn */
    }
  }

  function nextSequence() {
    sequence += 1;
    return sequence;
  }

  function releaseWaiters(list) {
    const waiting = list.splice(0);
    for (const resolve of waiting) {
      resolve();
    }
  }

  function markCancelled(reason) {
    if (stopReason || terminalSent) {
      return;
    }
    stopReason = reason || "aborted";
    pending.length = 0;
    releaseWaiters(slotWaiters);
    releaseWaiters(idleWaiters);
  }

  function onAbort() {
    markCancelled(abortReason(signal));
  }

  if (signal?.aborted) {
    markCancelled(abortReason(signal));
  } else if (signal && typeof signal.addEventListener === "function") {
    signal.addEventListener("abort", onAbort, { once: true });
  }

  async function writeOrStop(event) {
    if (stopReason || terminalSent) {
      return false;
    }
    try {
      await writeEvent(event);
      return true;
    } catch (error) {
      markCancelled("client_disconnect");
      error.isClientDisconnect = true;
      throw error;
    }
  }

  async function sendTerminal(event, payload) {
    if (terminalSent) {
      return;
    }
    terminalSent = true;
    pending.length = 0;
    releaseWaiters(slotWaiters);
    releaseWaiters(idleWaiters);
    try {
      let response;
      if (event === "turn_complete") {
        response = createCanonicalResponse({
          turnId,
          channel: "voice",
          content: payload.text,
          textSegments,
          audioSegments,
          sfxTimeline,
          generationStatus: "completed",
          deliveryStatus: deliveredSegments > 0 ? "partially_delivered" : "pending",
          channelMetadata: {
            acknowledgedIndexes: [],
            deliveredSegments,
            segmentCount: payload.segmentCount,
          },
        });
      } else if (event === "cancelled") {
        response = createCanonicalResponse({
          turnId,
          channel: "voice",
          content: generatedText,
          textSegments,
          audioSegments,
          sfxTimeline,
          generationStatus: "cancelled",
          deliveryStatus: payload.reason === "interrupted" ? "interrupted" : "cancelled",
          channelMetadata: {
            reason: payload.reason,
            acknowledgedIndexes: [],
            deliveredSegments,
          },
        });
      } else if (event === "error") {
        response = createCanonicalResponse({
          turnId,
          channel: "voice",
          content: generatedText,
          textSegments,
          audioSegments,
          sfxTimeline,
          generationStatus: "failed",
          deliveryStatus: deliveredSegments > 0 ? "partially_delivered" : "failed",
          channelMetadata: {
            stage: payload.stage,
            acknowledgedIndexes: [],
            deliveredSegments,
          },
        });
      }
      await writeEvent(createVoiceTurnStreamEvent({
        turnId,
        segmentId: null,
        sequence: nextSequence(),
        event,
        payload: response ? { ...payload, response } : payload,
      }));
    } catch {
      /* the client may already be gone */
    }
  }

  function wakePump() {
    releaseWaiters(idleWaiters);
    if (!pumpTask) {
      pumpTask = runPump();
    }
  }

  async function queueText(text) {
    while (pending.length >= queueCapacity && !stopReason && !failure) {
      await new Promise((resolve) => {
        slotWaiters.push(resolve);
        if (pending.length < queueCapacity || stopReason || failure) {
          releaseWaiters(slotWaiters);
        }
      });
    }
    if (stopReason || failure) {
      return;
    }
    const index = segmentIndex;
    segmentIndex += 1;
    const segmentId = `${turnId}:s${index}`;
    if (firstSegmentAt == null) {
      firstSegmentAt = offset();
    }
    stage("segment.speech_safe", { segmentId, segmentIndex: index });
    const wrote = await writeOrStop(createVoiceTurnStreamEvent({
      turnId,
      segmentId,
      sequence: nextSequence(),
      event: "text_segment",
      payload: { index, text },
    }));
    if (!wrote || stopReason) {
      return;
    }
    textSegments.push({ index, segmentId, text });
    pending.push({ index, text, segmentId });
    wakePump();
  }

  async function runPump() {
    try {
      while (!failure && !stopReason) {
        if (!pending.length) {
          if (generationDone || stopReason || failure) {
            break;
          }
          await new Promise((resolve) => {
            idleWaiters.push(resolve);
            if (pending.length || generationDone || stopReason || failure) {
              releaseWaiters(idleWaiters);
            }
          });
          continue;
        }
        const segment = pending[0];
        if (firstTtsDispatchAt == null) {
          firstTtsDispatchAt = offset();
        }
        stage("tts.dispatch", { segmentId: segment.segmentId, segmentIndex: segment.index });
        let audio;
        try {
          audio = await synthesize(segment.text, {
            signal,
            index: segment.index,
            segmentId: segment.segmentId,
          });
        } catch (error) {
          if (stopReason || signal?.aborted) {
            break;
          }
          error.stageName = "tts";
          throw error;
        }
        if (stopReason || signal?.aborted || pending[0] !== segment) {
          break;
        }
        if (firstTtsCompleteAt == null) {
          firstTtsCompleteAt = offset();
        }
        stage("tts.complete", { segmentId: segment.segmentId, segmentIndex: segment.index });
        const described = describeAudioPayload(audio?.buffer, audio?.contentType);
        if (!described.byteLength) {
          const error = new Error("Speech generation returned no audio.");
          error.stageName = "tts";
          throw error;
        }
        stage("audio.payload", { segmentId: segment.segmentId, segmentIndex: segment.index });
        audioSegments.push({
          index: segment.index,
          segmentId: segment.segmentId,
          contentType: described.contentType,
          byteLength: described.byteLength,
          delivered: true,
          acknowledged: false,
        });
        if (Array.isArray(audio?.sfx)) {
          for (const sfx of audio.sfx) {
            sfxTimeline.push(typeof sfx === "object" ? sfx : { tag: String(sfx) });
          }
        }
        const wroteAudio = await writeOrStop(createVoiceTurnStreamEvent({
          turnId,
          segmentId: segment.segmentId,
          sequence: nextSequence(),
          event: "audio_segment",
          payload: {
            index: segment.index,
            ...described,
            ...(Array.isArray(audio?.sfx) && audio.sfx.length ? { sfxTimeline: audio.sfx } : {}),
          },
        }));
        if (!wroteAudio || stopReason) {
          break;
        }
        const deliveredAt = offset();
        if (firstAudioAt == null) {
          firstAudioAt = deliveredAt;
        } else if (lastAudioAt != null) {
          segmentGapMs.push(deliveredAt - lastAudioAt);
        }
        lastAudioAt = deliveredAt;
        deliveredSegments += 1;
        if (audio?.telemetry?.emotionFrame) {
          emotionFrame = audio.telemetry.emotionFrame;
        }
        stage("audio.delivery", { segmentId: segment.segmentId, segmentIndex: segment.index });
        const wroteDone = await writeOrStop(createVoiceTurnStreamEvent({
          turnId,
          segmentId: segment.segmentId,
          sequence: nextSequence(),
          event: "segment_complete",
          payload: { index: segment.index },
        }));
        if (pending[0] === segment) {
          pending.shift();
        }
        releaseWaiters(slotWaiters);
        if (!wroteDone || stopReason) {
          break;
        }
      }
    } catch (error) {
      failure = error;
      pending.length = 0;
      releaseWaiters(slotWaiters);
      releaseWaiters(idleWaiters);
    }
  }

  function timing() {
    return {
      llmDispatchOffsetMs: llmDispatchAt,
      firstTokenOffsetMs: firstTokenAt,
      firstSpeechSegmentOffsetMs: firstSegmentAt,
      firstTtsDispatchOffsetMs: firstTtsDispatchAt,
      firstTtsCompleteOffsetMs: firstTtsCompleteAt,
      firstAudioDeliveryOffsetMs: firstAudioAt,
      segmentGapMs,
      turnCompleteOffsetMs: offset(),
    };
  }

  stage("turn.created");
  try {
    if (stopReason) {
      stage("cancel.request", { outcome: "cancelled" });
      await sendTerminal("cancelled", { reason: stopReason, deliveredSegments });
      stage("cancel.effective", { outcome: "cancelled" });
      stage("cleanup", { outcome: "cancelled" });
      return { status: "cancelled", reason: stopReason, deliveredSegments, generatedText };
    }

    await writeOrStop(createVoiceTurnStreamEvent({
      turnId,
      sequence: nextSequence(),
      event: "turn_started",
      payload: {
        queueCapacity,
        audio: VOICE_TURN_AUDIO_CONTRACT,
      },
    }));
    llmDispatchAt = offset();
    stage("llm.dispatch");
    wakePump();

    const generation = await generate(
      prepared.llmMessages,
      async (delta) => {
        if (stopReason || failure) {
          return;
        }
        generatedText += String(delta || "");
        if (emitTextDelta && delta) {
          await writeOrStop(createVoiceTurnStreamEvent({
            turnId,
            sequence: nextSequence(),
            event: "text_delta",
            payload: { text: String(delta) },
          }));
          if (stopReason) return;
        }
        if (firstTokenAt == null) {
          firstTokenAt = offset();
          stage("llm.first_token");
        }
        if (batchSpeech) {
          return;
        }
        const pieces = segmenter.push(delta);
        for (const text of pieces) {
          await queueText(text);
          if (stopReason || failure) {
            return;
          }
        }
      },
      {
        ...prepared.generationOptions,
        signal,
      },
    );
    generatedText = String(generation?.reply || generatedText).trim();

    if (!stopReason && !failure) {
      if (batchSpeech) {
        const combined = String(generation?.reply || "").trim();
        if (combined) {
          await queueText(combined);
        }
      } else {
        const flushed = segmenter.flush();
        for (const text of flushed) {
          await queueText(text);
          if (stopReason || failure) {
            break;
          }
        }
      }
    }
    generationDone = true;
    wakePump();
    await pumpTask;
    if (failure) {
      throw failure;
    }
    if (stopReason) {
      stage("cancel.request", { outcome: "cancelled" });
      await sendTerminal("cancelled", { reason: stopReason, deliveredSegments });
      stage("cancel.effective", { outcome: "cancelled" });
      stage("cleanup", { outcome: "cancelled" });
      return { status: "cancelled", reason: stopReason, deliveredSegments, generatedText };
    }

    const text = String(generation?.reply || "").trim();
    if (!text || deliveredSegments === 0) {
      await sendTerminal("error", {
        message: text ? "Speech generation returned no audio." : "The model returned an empty reply.",
        stage: text ? "tts" : "llm",
        recoverable: false,
        deliveredSegments,
        segmentIndex: null,
      });
      stage("cleanup", { outcome: "failure" });
      return { status: "error", deliveredSegments, generatedText };
    }

    try {
      persist?.(prepared, text);
    } catch (error) {
      error.stageName = "persist";
      throw error;
    }
    await sendTerminal("turn_complete", {
      text,
      personalityId: prepared.personalityId,
      personalityName: prepared.personality?.name || null,
      model: generation?.model || null,
      moodState: prepared.advanceMood ? prepared.moodState : null,
      moodLabel: prepared.advanceMood ? prepared.moodLabel : null,
      emotionFrame,
      segmentCount: deliveredSegments,
      timing: timing(),
    });
    stage("turn.complete");
    stage("cleanup");
    return {
      status: "complete",
      text,
      generatedText,
      deliveredSegments,
      timing: timing(),
    };
  } catch (error) {
    generationDone = true;
    releaseWaiters(idleWaiters);
    releaseWaiters(slotWaiters);
    if (pumpTask) {
      try {
        await pumpTask;
      } catch {
        /* pump records its own failure */
      }
    }
    if (stopReason || isAbortError(error, signal)) {
      const reason = stopReason || abortReason(signal);
      stage("cancel.request", { outcome: "cancelled" });
      await sendTerminal("cancelled", { reason, deliveredSegments });
      stage("cancel.effective", { outcome: "cancelled" });
      stage("cleanup", { outcome: "cancelled" });
      return { status: "cancelled", reason, deliveredSegments, generatedText };
    }
    await sendTerminal("error", {
      message: error?.message || "Voice turn failed.",
      stage: error?.stageName || "llm",
      recoverable: false,
      deliveredSegments,
      segmentIndex: null,
    });
    stage("cleanup", { outcome: "failure" });
    return { status: "error", deliveredSegments, generatedText, error };
  } finally {
    if (signal && typeof signal.removeEventListener === "function") {
      signal.removeEventListener("abort", onAbort);
    }
  }
}
