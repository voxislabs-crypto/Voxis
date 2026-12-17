// LiveKit Agents turn contract for the phone path (frontend live-call module).
// Defaults match LiveKit's VAD turn handling (endpointing min 500ms / max 3000ms,
// interruption on, min duration 800ms, min words 1, false-interruption 2000ms,
// resume on, preemptive TTS off). This module never imports the LLM, mood,
// memory, or TTS stack. The only brain contact is the injected `turn` function,
// which callers point at POST /api/internal/voice-turn.

import { emitVoiceStage, voiceMonotonicNow } from "./voiceTelemetry.js";

let turnSequence = 0;
const MAX_RESTORED_HISTORY_MESSAGES = 10;

function createTurnId() {
  turnSequence += 1;
  return `live-call-turn-${Date.now().toString(36)}-${turnSequence}`;
}

export const LIVEKIT_TURN_POLICY = {
  provider: "livekit-agents",
  wakePhrase: "hey voxis",
  endpointing: {
    minDelayMs: 500,
    maxDelayMs: 3000,
    mode: "vad",
  },
  interruption: {
    enabled: true,
    mode: "vad",
    minDurationMs: 800,
    minWords: 1,
    falseInterruptionTimeoutMs: 2000,
    resumeFalseInterruption: true,
  },
  preemptiveGeneration: true,
  preemptiveTts: false,
};

export function endpointCommitDelayMs(policy = LIVEKIT_TURN_POLICY) {
  const minDelay = Number(policy?.endpointing?.minDelayMs);
  const maxDelay = Number(policy?.endpointing?.maxDelayMs);
  const mode = String(policy?.endpointing?.mode || "vad");
  if (mode === "vad" || mode === "fixed") {
    return Math.min(minDelay, maxDelay);
  }
  return maxDelay;
}

export function shouldInterrupt({ speechMs, wordCount, interruption }) {
  if (!interruption?.enabled) {
    return false;
  }
  if (Number(speechMs) < Number(interruption.minDurationMs)) {
    return false;
  }
  if (Number(wordCount) < Number(interruption.minWords)) {
    return false;
  }
  return true;
}

export function wordCount(text) {
  return String(text || "").trim().split(/\s+/).filter(Boolean).length;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizePhrase(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\bvox\s+is\b/g, "voxis")
    .replace(/\s+/g, " ")
    .trim();
}

// Spoken stand-ins for the canonical "hey voxis" wake. These are whole phrases
// only: bare "box", "boxes", "boxis", and "ara" stay ordinary words.
const VOXIS_WAKE = "hey voxis";
const VOXIS_WAKE_PHRASES = [
  "hey boxes",
  "hey boxis",
  "hey box",
  "hey ara",
  "hey focus",
];
const VOXIS_WAKE_TOKENS = ["focus"];

function isVoxisWake(wake) {
  return wake === VOXIS_WAKE;
}

function applyVoxisAliases(normalized, wake) {
  if (!isVoxisWake(wake)) {
    return normalized;
  }
  let text = normalized;
  for (const phrase of VOXIS_WAKE_PHRASES) {
    const pattern = new RegExp(`\\b${phrase.split(" ").join("\\s+")}\\b`, "g");
    text = text.replace(pattern, VOXIS_WAKE);
  }
  return text.replace(/\s+/g, " ").trim();
}

function wakeTokenPattern(token) {
  if (token === "voxis") {
    return "vox(?:is|\\s+is)";
  }
  return escapeRegExp(token);
}

function voxisAliasSource() {
  const phrases = VOXIS_WAKE_PHRASES.map((phrase) => (
    `\\b${phrase.split(" ").map(escapeRegExp).join("\\W+")}\\b`
  ));
  const tokens = VOXIS_WAKE_TOKENS.map((token) => `\\b${escapeRegExp(token)}\\b`);
  return [...phrases, ...tokens].join("|");
}

function wakeExpression(phrase) {
  const wake = normalizePhrase(phrase);
  if (!wake) {
    return null;
  }
  const canonical = wake.split(" ").map(wakeTokenPattern).join("\\W+");
  const source = isVoxisWake(wake) ? `(?:${canonical}|${voxisAliasSource()})` : canonical;
  return new RegExp(source, "ig");
}

function containsWakeToken(text, token) {
  return new RegExp(`\\b${escapeRegExp(token)}\\b`, "i").test(text);
}

export function containsWake(text, phrase) {
  const normalized = normalizePhrase(text);
  const wake = normalizePhrase(phrase);
  if (!normalized || !wake) {
    return false;
  }
  const heard = applyVoxisAliases(normalized, wake);
  if (heard.includes(wake)) {
    return true;
  }
  const name = wake.split(" ").pop();
  if (name && name.length >= 4 && new RegExp(`\\b${wakeTokenPattern(name)}\\b`, "i").test(heard)) {
    return true;
  }
  return isVoxisWake(wake) && VOXIS_WAKE_TOKENS.some((token) => containsWakeToken(normalized, token));
}

export function stripWake(text, phrase) {
  const pattern = wakeExpression(phrase);
  if (!pattern) {
    return String(text || "").trim();
  }
  return String(text || "")
    .replace(pattern, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,!.?:;]+/, "")
    .trim();
}

// Words spoken before the wake stay out of the turn. "hello hello focus open
// the door" keeps "open the door" and drops the greeting.
export function textAfterWake(text, phrase) {
  const source = String(text || "");
  const pattern = wakeExpression(phrase);
  if (!pattern) {
    return source.trim();
  }
  const match = pattern.exec(source);
  if (!match) {
    return null;
  }
  return source
    .slice(match.index + match[0].length)
    .replace(/\s+/g, " ")
    .replace(/^[\s,!.?:;]+/, "")
    .trim();
}

// Browser SpeechRecognition marks isFinal at the first short pause, and on
// Chrome it then ends the session. That gap is not the user going quiet.
// The live call keeps collecting until this much silence passes while the
// recognizer is actually listening, then sends one final transcript.
const DEFAULT_LIVE_CALL_ENDPOINT_SILENCE_MS = 2200;

function configuredEndpointSilenceMs() {
  const configured = Number(import.meta.env?.VITE_LIVE_CALL_ENDPOINT_SILENCE_MS);
  if (!Number.isFinite(configured) || configured <= 0) {
    return DEFAULT_LIVE_CALL_ENDPOINT_SILENCE_MS;
  }
  return Math.min(5000, Math.max(1000, configured));
}

export const LIVE_CALL_ENDPOINT_SILENCE_MS = configuredEndpointSilenceMs();

function normalizeEchoText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Playback leaks into the mic. The assistant's own line, including the first
// words of it, is echo. A short new phrase is the caller talking over the reply.
export function isAssistantEcho(heard, reply) {
  const spokenWords = normalizeEchoText(heard).split(" ").filter(Boolean);
  const answerWords = normalizeEchoText(reply).split(" ").filter(Boolean);
  if (!spokenWords.length || !answerWords.length) {
    return false;
  }
  const spoken = spokenWords.join(" ");
  const answer = answerWords.join(" ");
  if (answerWords.slice(0, spokenWords.length).join(" ") === spoken) {
    return true;
  }
  return spokenWords.length >= 3 && answer.includes(spoken);
}

export function createLiveCallHearing({
  silenceMs = LIVE_CALL_ENDPOINT_SILENCE_MS,
  onTranscript,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
} = {}) {
  let heard = "";
  let live = "";
  let timer = null;
  let settled = false;
  let armedAt = null;
  let remainingMs = null;

  function hypothesis() {
    return [heard, live].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  }

  function clearSilence() {
    if (timer != null) {
      clearTimer(timer);
      timer = null;
    }
  }

  function armSilence(waitMs = silenceMs) {
    clearSilence();
    const wait = Math.max(0, Number(waitMs) || 0);
    armedAt = now();
    remainingMs = wait;
    timer = setTimer(() => {
      timer = null;
      armedAt = null;
      remainingMs = null;
      emit(true);
    }, wait);
  }

  // Chrome ends recognition on a short pause and the capture adapter restarts
  // it. That gap is not new silence, and it is not a reason to start the
  // whole window over. Freeze whatever time is left.
  function pauseSilence() {
    if (timer == null) {
      return;
    }
    const elapsed = Math.max(0, now() - (armedAt ?? now()));
    remainingMs = Math.max(0, (remainingMs ?? silenceMs) - elapsed);
    armedAt = null;
    clearSilence();
  }

  function emit(final) {
    const text = hypothesis();
    if (!text) {
      return;
    }
    if (final && settled) {
      return;
    }
    settled = Boolean(final);
    onTranscript?.({
      text,
      final: Boolean(final),
      endpointed: Boolean(final),
    });
  }

  return {
    hypothesis,
    pushResults(results) {
      const parts = [];
      const length = Number(results?.length || 0);
      for (let index = 0; index < length; index += 1) {
        const piece = String(results[index]?.[0]?.transcript || "").trim();
        if (piece) {
          parts.push(piece);
        }
      }
      live = parts.join(" ");
      if (!hypothesis()) {
        return;
      }
      settled = false;
      emit(false);
      armSilence();
    },
    finishSegment() {
      // The recognizer stopped. Freeze the silence clock so the restart gap
      // is not counted and the window does not start over.
      pauseSilence();
      if (!live) {
        return;
      }
      heard = hypothesis();
      live = "";
    },
    resumeListening() {
      if (settled || !hypothesis()) {
        return;
      }
      armSilence(remainingMs == null ? silenceMs : remainingMs);
    },
    reset() {
      clearSilence();
      heard = "";
      live = "";
      settled = false;
      armedAt = null;
      remainingMs = null;
    },
  };
}

function resolvePolicy(policy) {
  return {
    ...LIVEKIT_TURN_POLICY,
    ...policy,
    endpointing: {
      ...LIVEKIT_TURN_POLICY.endpointing,
      ...(policy?.endpointing || {}),
    },
    interruption: {
      ...LIVEKIT_TURN_POLICY.interruption,
      ...(policy?.interruption || {}),
    },
  };
}

// Real-time session used by a mic client. `turn` is the only way out to Voxis.
export function createLiveKitVoiceSession({
  turn,
  initialMessages = [],
  onPhase,
  onPlayback,
  onInterrupt,
  onError,
  onStatus,
  onUnrecognized,
  onDraft,
  trackDelivery = false,
  onDeliveredReply,
  policy: policyInput,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  emitStage = (event) => emitVoiceStage(event),
  sessionId,
} = {}) {
  const policy = resolvePolicy(policyInput);
  const restoredHistory = Array.isArray(initialMessages)
    ? initialMessages
      .filter((message) => (
        ["user", "assistant"].includes(String(message?.role || "").toLowerCase())
        && typeof message?.content === "string"
        && message.content.trim()
      ))
      .map((message) => ({
        role: String(message.role).toLowerCase(),
        content: message.content,
        ...(typeof message.createdAt === "string" ? { createdAt: message.createdAt } : {}),
      }))
      .slice(-MAX_RESTORED_HISTORY_MESSAGES)
    : [];
  const wakePhrase = policy.wakePhrase;
  let awake = !wakePhrase;
  let stripWakeFromUtterance = Boolean(String(wakePhrase || "").trim());
  let phase = awake ? "listening" : "idle";
  let pending = "";
  let history = restoredHistory;
  let speechStartedAt = null;
  let utteranceFinal = false;
  let endpointTimer = null;
  let interruptTimer = null;
  let falseTimer = null;
  let turnToken = 0;
  let activeTranscript = "";
  let delivery = null;
  let assistantTurn = null;
  let interruptedTurn = null;
  let interruptedUserTranscript = "";
  let reconcileForActiveTurn = null;
  const assistantTurns = new Map();
  let wakeLead = "";
  let stopped = false;
  let inputHeld = false;
  // Sealed speech segments for the turn that has not been submitted yet.
  // A VAD pause closes one segment. It does not replace the turn.
  let segments = [];
  let openSegment = null;
  let segmentBaseline = "";
  let activeUtteranceId = 0;
  let utteranceSeq = 0;
  // Per-session mute state. Every session owns its own epoch so that two
  // simultaneous or sequential calls can never share or relabel mute state.
  // `muteEpoch` only advances when the mute state actually changes; the
  // current epoch is what live microphone events must carry.
  const sessionKey = sessionId ?? `vc-${createTurnId()}`;
  let muteEpoch = 0;
  let currentMuteEpoch = 0;
  let muted = false;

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

  function startsWithLead(text) {
    return Boolean(wakeLead) && text.toLowerCase().startsWith(wakeLead.toLowerCase());
  }

  function rememberWakeLead(text) {
    const pattern = wakeExpression(wakePhrase);
    if (!pattern) {
      return text.trim();
    }
    const match = pattern.exec(text);
    if (!match) {
      return null;
    }
    wakeLead = text.slice(0, match.index + match[0].length);
    return textAfterWake(text, wakePhrase);
  }

  function commandFromTranscript(text) {
    let incoming = String(text || "");
    // The opening line can carry everything said before the wake. Cut once
    // at that wake, and keep cutting while the recognizer is still repeating
    // that same buffered line. Later sentences only lose the wake word itself.
    if (!wakeLead || startsWithLead(incoming)) {
      const after = rememberWakeLead(incoming);
      if (after != null) {
        incoming = after;
      }
    }
    if (stripWakeFromUtterance && containsWake(incoming, wakePhrase)) {
      incoming = stripWake(incoming, wakePhrase);
    }
    return incoming.replace(/\s+/g, " ").trim();
  }

  function emitPhase(next) {
    phase = next;
    onPhase?.(next);
  }

  function clearEndpoint() {
    if (endpointTimer != null) {
      clearTimer(endpointTimer);
      endpointTimer = null;
    }
  }

  function clearInterruptWatch() {
    if (interruptTimer != null) {
      clearTimer(interruptTimer);
      interruptTimer = null;
    }
    if (falseTimer != null) {
      clearTimer(falseTimer);
      falseTimer = null;
    }
  }

  function scheduleEndpoint(final, { endpointed = false } = {}) {
    clearEndpoint();
    // Hearing already waited out the silence window. A second commit delay
    // only stacks on that wait. Raw finals still use the VAD commit delay.
    const delay = endpointed
      ? 0
      : (final ? endpointCommitDelayMs(policy) : policy.endpointing.maxDelayMs);
    endpointTimer = setTimer(() => {
      endpointTimer = null;
      speechStartedAt = null;
      utteranceFinal = false;
      void commitTurn();
    }, delay);
  }

  function interruptNow() {
    if (phase !== "speaking" && phase !== "thinking") {
      return false;
    }
    clearEndpoint();
    if (assistantTurn && ["generating", "speaking"].includes(assistantTurn.status)) {
      if (reconcileForActiveTurn && !assistantTurn.fullText && !assistantTurn.committedText) {
        assistantTurn.status = "aborted";
        interruptedTurn = reconcileForActiveTurn;
      } else {
        assistantTurn.status = "interrupted";
        assistantTurn.interruptedAt = new Date(now()).toISOString();
        assistantTurn.interjectionText = "";
        assistantTurn.interjectionFinal = false;
        interruptedTurn = assistantTurn;
      }
      reconcileForActiveTurn = null;
      interruptedUserTranscript = activeTranscript;
    }
    finishDelivery(false);
    turnToken += 1;
    emitPhase("listening");
    onInterrupt?.();
    if (utteranceFinal && pending.trim()) {
      scheduleEndpoint(true);
    }
    return true;
  }

  function armInterruptWatch() {
    clearInterruptWatch();
    if (!policy.interruption.enabled) {
      return;
    }
    if (phase !== "speaking" && phase !== "thinking") {
      return;
    }
    interruptTimer = setTimer(() => {
      interruptTimer = null;
      const elapsed = now() - (speechStartedAt ?? now());
      const words = wordCount(pending);
      if (shouldInterrupt({
        speechMs: elapsed,
        wordCount: words,
        interruption: policy.interruption,
      })) {
        interruptNow();
        return;
      }
      if (elapsed >= policy.interruption.minDurationMs && words < policy.interruption.minWords) {
        falseTimer = setTimer(() => {
          falseTimer = null;
          if (wordCount(pending) >= policy.interruption.minWords) {
            return;
          }
          clearCapturedSpeech();
        }, policy.interruption.falseInterruptionTimeoutMs);
      }
    }, policy.interruption.minDurationMs);
  }

  async function commitTurn() {
    const transcript = pending.trim();
    pending = "";
    clearSegmentBuffer();
    speechStartedAt = null;
    utteranceFinal = false;
    activeTranscript = transcript;
    if (!transcript || !awake || stopped) {
      activeTranscript = "";
      return;
    }
    if (phase === "speaking" || phase === "thinking") {
      return;
    }

    const startedAt = voiceMonotonicNow();
    const turnId = createTurnId();
    const acceptedAt = voiceMonotonicNow();
    emitStageEvent({
      event: "voice.stage",
      turnId,
      stage: "turn.accepted",
      durationMs: acceptedAt - startedAt,
      outcome: "success",
    });

    const token = ++turnToken;
    const messages = history.slice();
    let previousInterruptedTurn = interruptedTurn;
    if (previousInterruptedTurn && !previousInterruptedTurn.fullText
        && !previousInterruptedTurn.committedText && interruptedUserTranscript
        && extendsUtterance(interruptedUserTranscript, transcript)) {
      previousInterruptedTurn.status = "aborted";
      previousInterruptedTurn = null;
    }
    interruptedTurn = null;
    if (previousInterruptedTurn) {
      previousInterruptedTurn.interjectionText = transcript;
      previousInterruptedTurn.interjectionFinal = true;
    }
    reconcileForActiveTurn = previousInterruptedTurn;
    if (trackDelivery) {
      delivery = { turnId, messages, transcript, text: "", generated: false, playbackEnded: false };
      assistantTurn = {
        turnId,
        status: "generating",
        fullText: null,
        committedText: "",
        committedSegmentIds: [],
        interjectionText: "",
        interjectionFinal: false,
      };
      assistantTurns.set(turnId, assistantTurn);
      if (assistantTurns.size > 40) assistantTurns.delete(assistantTurns.keys().next().value);
    }
    emitPhase("thinking");
    try {
      const result = await turn({
        acceptedAt,
        transcript,
        messages,
        turnId,
        ...(previousInterruptedTurn ? { previousInterruptedTurn } : {}),
        onTextDelta: (delta) => {
          if (token !== turnToken || assistantTurn?.turnId !== turnId
              || !["generating", "speaking"].includes(assistantTurn.status)) return;
          assistantTurn.fullText = (assistantTurn.fullText || "") + delta;
        },
        beginSpeaking: () => {
          if (stopped || token !== turnToken) {
            return false;
          }
          if (phase === "speaking") {
            return true;
          }
          if (phase !== "thinking") {
            return false;
          }
          emitPhase("speaking");
          if (assistantTurn?.turnId === turnId) assistantTurn.status = "speaking";
          return true;
        },
      });
      if (stopped || token !== turnToken) {
        return;
      }
      reconcileForActiveTurn = null;
      if (trackDelivery) {
        if (assistantTurn?.turnId === turnId && assistantTurn.status !== "interrupted") {
          assistantTurn.fullText = String(result?.text || assistantTurn.fullText || "");
        }
        if (delivery?.turnId === turnId) {
          delivery.generated = true;
          if (delivery.playbackEnded) finishDelivery(true);
        }
      } else {
        history = [
          ...messages,
          { role: "user", content: transcript },
          { role: "assistant", content: String(result?.text || "") },
        ].slice(-40);
      }
      if (result?.streamed === true) {
        if (phase === "thinking") {
          emitPhase("listening");
        }
      } else if (phase !== "speaking") {
        emitPhase("speaking");
        if (assistantTurn?.turnId === turnId) assistantTurn.status = "speaking";
      }
      onPlayback?.({
        audioUrl: result?.audioUrl || "",
        text: String(result?.text || ""),
        moodState: result?.moodState || null,
        moodLabel: result?.moodLabel || null,
        emotionFrame: result?.emotionFrame || null,
        turnId,
      });
    } catch (error) {
      if (stopped || token !== turnToken) {
        return;
      }
      if (assistantTurn?.turnId === turnId) assistantTurn.status = "aborted";
      if (previousInterruptedTurn && !interruptedTurn) interruptedTurn = previousInterruptedTurn;
      finishDelivery(false);
      emitPhase("listening");
      onError?.(error);
    }
  }

  function normalizeWords(value) {
    return String(value || "")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function clearSegmentBuffer() {
    segments = [];
    openSegment = null;
    segmentBaseline = "";
  }

  function clearCapturedSpeech() {
    pending = "";
    speechStartedAt = null;
    utteranceFinal = false;
    clearSegmentBuffer();
  }

  function sealOpenSegment() {
    if (!openSegment?.text) {
      openSegment = null;
      return;
    }
    const existing = segments.find((segment) => segment.id === openSegment.id);
    if (existing) {
      existing.text = openSegment.text;
    } else {
      segments.push(openSegment);
    }
    openSegment = null;
  }

  function composeSegments() {
    const parts = [];
    if (segmentBaseline) {
      parts.push(segmentBaseline);
    }
    for (const segment of segments) {
      if (segment?.text) {
        parts.push(segment.text);
      }
    }
    if (openSegment?.text) {
      parts.push(openSegment.text);
    }
    let acc = "";
    for (const part of parts) {
      const next = String(part || "").replace(/\s+/g, " ").trim();
      if (!next) {
        continue;
      }
      if (!acc) {
        acc = next;
        continue;
      }
      const accNorm = normalizeWords(acc);
      const nextNorm = normalizeWords(next);
      if (!nextNorm || nextNorm === accNorm || accNorm.endsWith(` ${nextNorm}`)) {
        continue;
      }
      if (nextNorm.startsWith(accNorm)) {
        acc = next;
        continue;
      }
      acc = `${acc} ${next}`.replace(/\s+/g, " ").trim();
    }
    return acc;
  }

  function rememberSegment(id, command, { final }) {
    if (!command) {
      return;
    }
    if (openSegment?.text && openSegment.id !== id) {
      sealOpenSegment();
    }
    const existing = segments.find((segment) => segment.id === id);
    if (existing) {
      existing.text = command;
      if (openSegment?.id === id) {
        openSegment = null;
      }
      return;
    }
    if (!final) {
      openSegment = { id, text: command };
      return;
    }
    const last = segments[segments.length - 1];
    if (last && normalizeWords(last.text) === normalizeWords(command)) {
      if (openSegment?.id === id) {
        openSegment = null;
      }
      return;
    }
    if (openSegment?.id === id) {
      openSegment = null;
    }
    segments.push({ id, text: command });
  }

  function resolveSegmentId(utteranceId) {
    if (utteranceId != null && utteranceId !== "" && Number.isFinite(Number(utteranceId))) {
      activeUtteranceId = Number(utteranceId);
    }
    return activeUtteranceId;
  }

  function extendsUtterance(previous, next) {
    const prev = normalizeWords(previous);
    const nextNorm = normalizeWords(next);
    return Boolean(prev) && Boolean(nextNorm) && nextNorm !== prev && nextNorm.startsWith(prev);
  }

  function holdInput() {
    inputHeld = true;
    clearEndpoint();
    clearInterruptWatch();
    clearCapturedSpeech();
  }

  function releaseInput() {
    inputHeld = false;
  }

  function discardBarge() {
    if (phase !== "speaking" && phase !== "thinking") {
      return;
    }
    clearInterruptWatch();
    clearEndpoint();
    clearCapturedSpeech();
  }

  function previewCommand(text) {
    const incoming = String(text || "").trim();
    if (!incoming) {
      return "";
    }
    if (!awake) {
      if (!containsWake(incoming, wakePhrase)) {
        return "";
      }
      return String(textAfterWake(incoming, wakePhrase) || "").replace(/\s+/g, " ").trim();
    }
    let command = incoming;
    if (wakeLead && startsWithLead(command)) {
      const after = textAfterWake(command, wakePhrase);
      if (after != null) {
        command = after;
      }
    }
    if (stripWakeFromUtterance && containsWake(command, wakePhrase)) {
      command = stripWake(command, wakePhrase);
    }
    return command.replace(/\s+/g, " ").trim();
  }

  // Cumulative browser drafts. Segment partials go through notePartial so a
  // pause cannot submit the turn while the next phrase is still open.
  function noteLiveDraft(text) {
    if (stopped || inputHeld) {
      return;
    }
    onDraft?.({ text: previewCommand(text) });
  }

  function publishSegmentDraft() {
    pending = composeSegments();
    onDraft?.({ text: pending });
    return pending;
  }

  // Fail-closed provenance validation shared by every microphone-originated
  // event (speech_start, partial, endpoint). Returns false when the event must
  // be dropped before it can mutate turn state. Events from another session or
  // from an earlier mute epoch are always rejected once the session has a mute
  // history. Events without epoch metadata are only accepted before the first
  // mute, preserving the browser-recognition path.
  function acceptMicEvent(event, label) {
    const incomingSession = event?.sessionId;
    if (incomingSession !== undefined && incomingSession !== null && incomingSession !== sessionKey) {
      onStatus?.({ type: "error", message: `Ignored ${label} from a stale session.` });
      return false;
    }
    if (muteEpoch > 0) {
      if (event?.muteEpoch === undefined || event?.muteEpoch === null) {
        onStatus?.({ type: "error", message: `Ignored ${label} with a missing mute epoch.` });
        return false;
      }
      if (Number(event.muteEpoch) !== Number(currentMuteEpoch)) {
        onStatus?.({ type: "error", message: `Ignored ${label} from a stale mute epoch.` });
        return false;
      }
    }
    return true;
  }

  // speech_start while a reply is playing is the barge-in. speech_start while
  // the caller is still composing a turn only cancels the silence timer.
  function noteSpeechStart(event) {
    if (stopped) {
      return false;
    }
    // Validate provenance before interruptNow() so a stale event cannot cancel
    // an active assistant turn.
    if (!acceptMicEvent(event, "speech_start")) {
      return false;
    }
    const wasThinking = phase === "thinking";
    const captured = activeTranscript;
    const assistantStarted = Boolean(assistantTurn?.fullText || assistantTurn?.committedText);
    const assistantBusy = phase === "speaking" || phase === "thinking";
    clearEndpoint();
    utteranceFinal = false;
    if (assistantBusy) {
      if (speechStartedAt == null) speechStartedAt = now();
      armInterruptWatch();
    }
    // A speech-start is only a candidate barge-in. The watch interrupts only
    // after the configured duration and recognized-word threshold are met.
    // Keep the confirmation watch armed while speech is recognized.
    const interrupted = false;
    const nextId = event?.utteranceId;
    if (nextId != null && nextId !== "" && Number.isFinite(Number(nextId))) {
      const id = Number(nextId);
      if (openSegment?.text && openSegment.id !== id) {
        sealOpenSegment();
      }
      activeUtteranceId = id;
    } else {
      sealOpenSegment();
      utteranceSeq += 1;
      activeUtteranceId = utteranceSeq;
    }
    if (!interrupted) {
      clearEndpoint();
      utteranceFinal = false;
      publishSegmentDraft();
      return false;
    }
    // The pause already submitted this turn. Keep those words and let the
    // resumed phrase append, instead of starting from an empty line.
    if (wasThinking && captured && !composeSegments() && !assistantStarted) {
      segmentBaseline = captured;
    }
    publishSegmentDraft();
    return true;
  }

  function adoptContinuation(turnText, stamp, { final, endpointed }) {
    clearInterruptWatch();
    activeTranscript = "";
    pending = turnText;
    speechStartedAt = stamp;
    utteranceFinal = Boolean(final);
    if (assistantTurn && assistantTurn.status !== "interrupted") assistantTurn.status = "aborted";
    if (reconcileForActiveTurn && !interruptedTurn) interruptedTurn = reconcileForActiveTurn;
    reconcileForActiveTurn = null;
    finishDelivery(false);
    turnToken += 1;
    emitPhase("listening");
    onInterrupt?.();
    if (final) {
      scheduleEndpoint(true, { endpointed });
    } else {
      clearEndpoint();
    }
  }

  function noteUtterance({
    text,
    final = false,
    endpointed = false,
    at,
    speechMs,
    segment = false,
    utteranceId,
  } = {}) {
    if (stopped || inputHeld) {
      return;
    }
    const incoming = String(text || "").trim();
    if (!incoming) {
      return;
    }
    const stamp = Number.isFinite(at) ? at : now();

    if (!awake) {
      if (!containsWake(incoming, wakePhrase)) {
        if (final && !segment) {
          onUnrecognized?.(incoming);
          onDraft?.({ text: "" });
        } else if (!segment) {
          onDraft?.({ text: "" });
        } else if (!final) {
          clearEndpoint();
          utteranceFinal = false;
        }
        return;
      }
      if (segment && !final) {
        // The wake is in this phrase. Later segments must stay in the same
        // turn even when this phrase's endpoint is still decoding.
        awake = true;
        if (phase === "idle") {
          emitPhase("listening");
        }
        const id = resolveSegmentId(utteranceId);
        const preview = commandFromTranscript(incoming);
        if (preview) {
          rememberSegment(id, preview, { final: false });
        }
        publishSegmentDraft();
        clearEndpoint();
        utteranceFinal = false;
        return;
      }
      awake = true;
      emitPhase("listening");
    }

    const command = commandFromTranscript(incoming);
    if (!command) {
      if (!segment) {
        clearCapturedSpeech();
        clearEndpoint();
        onDraft?.({ text: "" });
      }
      return;
    }
    if (phase === "thinking" && assistantTurn?.fullText
        && normalizeWords(command) !== normalizeWords(activeTranscript)
        && !extendsUtterance(activeTranscript, command)) {
      interruptNow();
    }

    let latestPiece = command;
    let olderFinalWhileNewerOpen = false;
    if (segment) {
      const id = resolveSegmentId(utteranceId);
      olderFinalWhileNewerOpen = Boolean(final && openSegment?.text && openSegment.id !== id);
      const bufferEmpty = !segmentBaseline && segments.length === 0 && !openSegment;
      if (phase === "thinking" && activeTranscript && bufferEmpty && !olderFinalWhileNewerOpen) {
        if (normalizeWords(command) === normalizeWords(activeTranscript)) {
          return;
        }
        if (extendsUtterance(activeTranscript, command)) {
          clearSegmentBuffer();
          rememberSegment(id, command, { final });
          pending = composeSegments();
          onDraft?.({ text: pending });
          const elapsed = Math.max(stamp - (speechStartedAt ?? stamp), Number(speechMs) || 0);
          // Transcript continuation is already recognized speech; preserve it.
          adoptContinuation(pending, stamp, { final, endpointed: false });
          return;
        }
        // The submitted line was only the phrase before this pause.
        segmentBaseline = activeTranscript;
      }
      rememberSegment(id, command, { final });
      latestPiece = command;
      pending = composeSegments();
    } else {
      clearSegmentBuffer();
      pending = command;
    }
    onDraft?.({ text: pending });

    if (segment && (!final || olderFinalWhileNewerOpen)) {
      if (phase === "speaking") {
        const elapsed = Math.max(stamp - (speechStartedAt ?? stamp), Number(speechMs) || 0);
        if (shouldInterrupt({ speechMs: elapsed, wordCount: wordCount(pending), interruption: policy.interruption })) {
          interruptNow();
          return;
        }
      }
      if (phase === "thinking") {
        const changed = normalizeWords(pending) !== normalizeWords(activeTranscript);
        if (changed && pending.trim()) {
          const elapsed = Math.max(stamp - (speechStartedAt ?? stamp), Number(speechMs) || 0);
          if (!shouldInterrupt({ speechMs: elapsed, wordCount: wordCount(pending), interruption: policy.interruption })) return;
          adoptContinuation(pending, stamp, { final: false, endpointed: false });
        }
        return;
      }
      clearEndpoint();
      utteranceFinal = false;
      return;
    }

    if (phase === "thinking") {
      let turnText = pending;
      if (!segment && command === activeTranscript) {
        return;
      }
      if (segment && normalizeWords(pending) === normalizeWords(activeTranscript)) {
        return;
      }
      if (!segment) {
        turnText = command;
      }
      const elapsed = Math.max(stamp - (speechStartedAt ?? stamp), Number(speechMs) || 0);
      const heardWords = wordCount(segment ? latestPiece : command);
      // A finalized recognized interjection is sufficient during thinking.
      // The caller was still going when the short phrase was sent. Drop that
      // turn and keep the aggregated line instead of talking over them.
      adoptContinuation(turnText, stamp, { final, endpointed: segment ? false : endpointed });
      return;
    }

    const assistantBusy = phase === "speaking";
    if (speechStartedAt == null) {
      speechStartedAt = stamp;
      utteranceFinal = false;
      if (assistantBusy) {
        armInterruptWatch();
      }
    }

    if (final) {
      utteranceFinal = true;
    }

    if (assistantBusy) {
      const elapsed = Math.max(stamp - speechStartedAt, Number(speechMs) || 0);
      const heardWords = wordCount(segment ? latestPiece : command);
      if (final && elapsed < policy.interruption.minDurationMs) {
        clearInterruptWatch();
        clearCapturedSpeech();
        return;
      }
      if (shouldInterrupt({
        speechMs: elapsed,
        wordCount: heardWords,
        interruption: policy.interruption,
      })) {
        interruptNow();
      }
      return;
    }

    if (final) {
      // A segment final already waited out VAD silence. The turn itself still
      // waits the configured commit delay, so the next phrase can append.
      scheduleEndpoint(true, { endpointed: segment ? false : endpointed });
    } else {
      clearEndpoint();
    }
  }

  function noteTranscript(event = {}) {
    noteUtterance({ ...event, segment: false });
  }

  function notePartial(text, meta = {}) {
    const isEvent = Boolean(text) && typeof text === "object";
    // Validate provenance from the event object when present, otherwise from
    // the metadata argument. A plain string carries no epoch of its own.
    if (!acceptMicEvent(isEvent ? text : (meta || {}), "partial")) {
      return;
    }
    if (isEvent) {
      noteUtterance({ ...text, final: false, segment: true });
      return;
    }
    noteUtterance({ text, final: false, segment: true, ...(meta || {}) });
  }

  function noteSegment(event = {}) {
    if (!acceptMicEvent(event, "endpoint")) {
      return;
    }
    noteUtterance({ ...event, final: event.final !== false, segment: true });
  }

  function finishDelivery(complete) {
    if (!trackDelivery || !delivery) return;
    const finished = delivery;
    delivery = null;
    if (assistantTurn?.turnId === finished.turnId && assistantTurn.status !== "interrupted") {
      assistantTurn.status = complete ? "completed" : "aborted";
    }
    const content = finished.text ? `${complete ? "" : "[Partial] "}${finished.text}` : "";
    history = [
      ...finished.messages,
      ...(content ? [
        { role: "user", content: finished.transcript },
        { role: "assistant", content },
      ] : []),
    ].slice(-40);
    if (content) onDeliveredReply?.({ turnId: finished.turnId, text: content, complete });
  }

  function notifyPlaybackEnded() {
    if (stopped) {
      return;
    }
    clearInterruptWatch();
    if (delivery) {
      delivery.playbackEnded = true;
      if (delivery.generated) finishDelivery(true);
    }
    if (phase === "speaking") {
      emitPhase("listening");
    }
    if (utteranceFinal && pending.trim() && phase === "listening") {
      scheduleEndpoint(true);
    }
  }

  function stop() {
    finishDelivery(false);
    stopped = true;
    turnToken += 1;
    clearEndpoint();
    clearInterruptWatch();
    clearCapturedSpeech();
    activeTranscript = "";
    assistantTurn = null;
    interruptedTurn = null;
    reconcileForActiveTurn = null;
    assistantTurns.clear();
    activeUtteranceId = 0;
    utteranceSeq = 0;
    wakeLead = "";
    awake = !wakePhrase;
    inputHeld = false;
    emitPhase("idle");
  }

  onPhase?.(phase);

  return {
    noteTranscript,
    notePartial,
    noteSegment,
    noteLiveDraft,
    noteSpeechStart,
    // Single owner of this session's mute state. The UI calls this; the
    // returned epoch is the one the capture adapter must stamp on the wire so
    // both ends agree. Advancing only on a real change keeps duplicate
    // mute(true) calls from invalidating in-flight events.
    setMuted(nextMuted) {
      const next = Boolean(nextMuted);
      if (next === muted) {
        return currentMuteEpoch;
      }
      muted = next;
      muteEpoch += 1;
      currentMuteEpoch = muteEpoch;
      return currentMuteEpoch;
    },
    getMuteState() {
      return { sessionId: sessionKey, muted, muteEpoch, currentMuteEpoch };
    },
    noteSegmentDelivered({ turnId, text } = {}) {
      if (delivery?.turnId !== turnId || !text) return;
      delivery.text = [delivery.text, text].filter(Boolean).join(" ");
    },
    noteSegmentAcknowledged({ turnId, segmentId, text } = {}) {
      const state = assistantTurns.get(turnId);
      if (!state || !segmentId || !text || state.committedSegmentIds.includes(segmentId)) return;
      state.committedSegmentIds.push(segmentId);
      state.committedText = [state.committedText, text].filter(Boolean).join(" ");
    },
    getAssistantTurnState() {
      return assistantTurn && { ...assistantTurn, committedSegmentIds: [...assistantTurn.committedSegmentIds] };
    },
    noteGenerationComplete(turnId) {
      if (delivery?.turnId !== turnId) return;
      delivery.generated = true;
      if (delivery.playbackEnded) finishDelivery(true);
    },
    notifyPlaybackFailed() {
      finishDelivery(false);
      if (!stopped) emitPhase("listening");
    },
    notifyPlaybackEnded,
    holdInput,
    releaseInput,
    discardBarge,
    stop,
    getPhase: () => phase,
  };
}

// Deterministic phone script. Brain time is applied to the playback clock and
// is not included in silence-to-dispatch latency. Preemptive generation does
// not move the commit earlier than the VAD endpoint delay, so a cancelled
// utterance cannot start a brain call.
export function runLiveKitPhoneScript(script, policyInput = LIVEKIT_TURN_POLICY) {
  const policy = resolvePolicy(policyInput);
  const delay = endpointCommitDelayMs(policy);
  let clock = 0;
  let awake = !policy.wakePhrase;
  let pending = "";
  let lastSpeechEnd = null;
  const calls = [];

  function takeSpeech(text, durationMs) {
    clock += durationMs;
    if (!awake) {
      const combined = [pending, text].filter(Boolean).join(" ");
      if (!containsWake(combined, policy.wakePhrase)) {
        return;
      }
      awake = true;
      pending = stripWake(combined, policy.wakePhrase);
      lastSpeechEnd = pending ? clock : null;
      return;
    }
    pending = [pending, text].filter(Boolean).join(" ").trim();
    lastSpeechEnd = clock;
  }

  function finishOpeningTurn() {
    if (!awake || !pending || lastSpeechEnd == null || calls.length > 0) {
      return;
    }
    const dispatchAt = lastSpeechEnd + delay;
    calls.push({
      at: dispatchAt,
      transcript: pending,
      silenceToDispatchMs: dispatchAt - lastSpeechEnd,
    });
    pending = "";
    clock = dispatchAt;
  }

  for (const act of script.opening) {
    if (Number.isFinite(act.gapMs)) {
      const target = clock + act.gapMs;
      if (awake && pending && lastSpeechEnd != null) {
        const dispatchAt = lastSpeechEnd + delay;
        if (dispatchAt <= target && calls.length === 0) {
          calls.push({
            at: dispatchAt,
            transcript: pending,
            silenceToDispatchMs: dispatchAt - lastSpeechEnd,
          });
          pending = "";
          lastSpeechEnd = null;
        }
      }
      clock = target;
      continue;
    }
    takeSpeech(act.text, act.durationMs);
  }

  finishOpeningTurn();

  const first = calls[0];
  const playbackStart = first.at + script.brainMs;
  const playbackEnd = playbackStart + script.audioDurationMs;
  const bargeStart = playbackStart + script.barge.atPlaybackMs;
  const bargeEnd = bargeStart + script.barge.durationMs;
  const speechMs = script.barge.durationMs;
  const words = wordCount(script.barge.text);
  const interruptAt = bargeStart + policy.interruption.minDurationMs;
  const overlapsPlayback = bargeStart < playbackEnd && interruptAt < playbackEnd;
  const utteranceKept = overlapsPlayback && shouldInterrupt({
    speechMs,
    wordCount: words,
    interruption: policy.interruption,
  }) && interruptAt <= bargeEnd;
  const recoveryMs = utteranceKept ? interruptAt - bargeStart : Math.max(0, playbackEnd - bargeStart);

  if (utteranceKept) {
    calls.push({
      at: bargeEnd + delay,
      transcript: script.barge.text,
      silenceToDispatchMs: delay,
    });
  }

  return {
    provider: policy.provider,
    turnLatencyMs: first.silenceToDispatchMs,
    calls,
    interruption: {
      recoveryMs,
      utteranceKept,
      interruptAt: utteranceKept ? interruptAt : null,
    },
    playback: { start: playbackStart, end: playbackEnd },
  };
}
