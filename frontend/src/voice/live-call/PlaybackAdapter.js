// Live-call playback owns one HTMLAudioElement created in the live-call click.
// Chat keeps the visible <audio> tag for ordinary clips and sound effects.
// The call never writes that tag's src.
//
// Sentence WAVs are complete files. They play on the owned element in index
// order. An AudioContext is not used: a suspended context skips buffers whose
// start time is already in the past, so the reply ends with no sound.

import { emitVoiceStage, voiceMonotonicNow } from "./voiceTelemetry.js";
import { VOICE_TURN_QUEUE_CAPACITY } from "./voiceTurnStreamContract.js";

const CLOSED_TURN_LIMIT = 16;
const UNLOCK_SRC = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";

function defaultCreateAudioElement() {
  if (typeof Audio !== "function") {
    throw new Error("Audio playback is not available in this browser.");
  }
  const audio = new Audio();
  audio.preload = "auto";
  return audio;
}

function srcIs(audio, url) {
  if (!audio || !url) {
    return false;
  }
  if (audio.src === url) {
    return true;
  }
  const attribute = typeof audio.getAttribute === "function" ? audio.getAttribute("src") : "";
  return attribute === url;
}

const PLAY_START_TIMEOUT_MS = 8000;
const PLAYBACK_WATCHDOG_SLACK_MS = 1000;
const UNKNOWN_DURATION_WATCHDOG_MS = 45000;

export function createLiveCallPlaybackAdapter({
  createAudioElement = defaultCreateAudioElement,
  getPlaybackRate,
  onPlaybackEnded,
  onPlaybackError,
  onAudibleStart,
  onSegmentDelivered,
  onSfxEvent,
  requirePlaybackEvidence = false,
  scheduleRetry = (fn) => {
    setTimeout(fn, 0);
  },
  scheduleStall = (fn, ms) => setTimeout(fn, ms),
  clearStall = (id) => clearTimeout(id),
  mountTarget,
  emitStage = (event) => emitVoiceStage(event),
  queueCapacity = VOICE_TURN_QUEUE_CAPACITY,
} = {}) {
  let token = null;
  let playing = false;
  let disposed = false;
  let activeTurnId = null;
  let playbackStartedAt = null;
  let mode = "idle";
  let queue = [];
  let queueOpen = false;
  let segmentBusy = false;
  let nextIndex = 0;
  let currentUrl = "";
  let currentSegment = null;
  let audioElement = null;
  let clipSerial = 0;
  let startTimer = null;
  let watchdogTimer = null;
  let watchdogAudio = null;
  let watchdogListener = null;
  let sfxTimeUpdateHandler = null;
  const closedTurns = [];
  const capacityWaiters = [];

  function emitStageEvent(event) {
    try {
      emitStage?.(event);
    } catch {
      /* telemetry must never break the turn */
    }
  }

  function revokeUrl(url) {
    if (typeof url === "string" && url.startsWith("blob:") && typeof URL?.revokeObjectURL === "function") {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
    }
  }

  function rememberClosed(turnId) {
    if (!turnId || closedTurns.includes(turnId)) {
      return;
    }
    closedTurns.push(turnId);
    while (closedTurns.length > CLOSED_TURN_LIMIT) {
      closedTurns.shift();
    }
  }

  function releaseCapacity() {
    const waiting = capacityWaiters.splice(0);
    for (const resolve of waiting) {
      resolve();
    }
  }

  function queuedCount() {
    return queue.length + (segmentBusy ? 1 : 0);
  }

  function waitForCapacity(limit = queueCapacity) {
    if (queuedCount() < limit || disposed || mode !== "queue") {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      capacityWaiters.push(resolve);
    });
  }

  function clearHandle(id) {
    if (id == null) {
      return;
    }
    try {
      clearStall?.(id);
    } catch {
      /* ignore */
    }
  }

  function clearClipTimers() {
    clearHandle(startTimer);
    startTimer = null;
    clearHandle(watchdogTimer);
    watchdogTimer = null;
    if (watchdogAudio && watchdogListener) {
      try {
        watchdogAudio.removeEventListener?.("loadedmetadata", watchdogListener);
        watchdogAudio.removeEventListener?.("durationchange", watchdogListener);
      } catch {
        /* ignore */
      }
    }
    watchdogAudio = null;
    watchdogListener = null;
    if (audioElement && sfxTimeUpdateHandler && audioElement.ontimeupdate === sfxTimeUpdateHandler) {
      audioElement.ontimeupdate = null;
    }
    sfxTimeUpdateHandler = null;
  }

  function mountParent() {
    if (mountTarget) {
      return mountTarget;
    }
    if (typeof document !== "undefined" && document.body) {
      return document.body;
    }
    return null;
  }

  function ensureElement() {
    if (!audioElement) {
      audioElement = createAudioElement();
      audioElement.preload = "auto";
      // A detached element plays the first clip and then stops firing
      // ended, so the call stays on speaking and the next reply is ignored.
      // display:none (the hidden attribute) stalls that same pipeline.
      // Park it in the document, off screen, without hiding it.
      const parent = mountParent();
      if (parent && typeof audioElement.setAttribute === "function") {
        audioElement.setAttribute("data-voxis-call-audio", "true");
        audioElement.setAttribute("aria-hidden", "true");
        audioElement.hidden = false;
        if (audioElement.style) {
          audioElement.style.position = "fixed";
          audioElement.style.left = "0";
          audioElement.style.top = "0";
          audioElement.style.width = "1px";
          audioElement.style.height = "1px";
          audioElement.style.opacity = "0";
          audioElement.style.pointerEvents = "none";
        }
        if (!audioElement.isConnected && typeof parent.appendChild === "function") {
          parent.appendChild(audioElement);
        }
      }
    }
    return audioElement;
  }

  function prepareClip(audio, url, playbackRate) {
    audio.onended = null;
    audio.onplaying = null;
    audio.ontimeupdate = null;
    try {
      audio.pause();
    } catch {
      /* not playing yet */
    }
    // The first file leaves the element ended. play() on that state resolves
    // without starting the next file and without firing ended again, so the
    // mic never reopens. Reset, then assign the new file. Do not set src to
    // "" — Chrome treats that as the current page and errors the element.
    try {
      audio.removeAttribute?.("src");
    } catch {
      /* ignore */
    }
    try {
      audio.load?.();
    } catch {
      /* ignore */
    }
    audio.muted = false;
    audio.volume = 1;
    audio.preload = "auto";
    audio.src = url;
    audio.playbackRate = playbackRate;
  }

  function haltElement() {
    clearClipTimers();
    if (!audioElement) {
      return;
    }
    audioElement.onended = null;
    audioElement.onplaying = null;
    try {
      audioElement.pause();
    } catch {
      /* already stopped */
    }
  }

  function clearQueue({ revoke = true } = {}) {
    if (revoke) {
      for (const item of queue) {
        revokeUrl(item.url);
      }
      revokeUrl(currentUrl);
    }
    queue = [];
    currentUrl = "";
    currentSegment = null;
    segmentBusy = false;
    queueOpen = false;
    nextIndex = 0;
    releaseCapacity();
  }

  function finishQueue() {
    if (mode !== "queue" || !playing) {
      return;
    }
    playing = false;
    token = null;
    mode = "idle";
    const turnId = activeTurnId;
    rememberClosed(turnId);
    activeTurnId = null;
    queueOpen = false;
    nextIndex = 0;
    emitStageEvent({
      event: "voice.stage",
      turnId,
      stage: "playback.end",
      durationMs: voiceMonotonicNow() - (playbackStartedAt || voiceMonotonicNow()),
      outcome: "success",
    });
    releaseCapacity();
    onPlaybackEnded?.();
  }

  function failPlayback(playError, playToken, turnIdValue, startedAt) {
    emitStageEvent({
      event: "voice.stage",
      turnId: turnIdValue,
      stage: "playback.play",
      durationMs: voiceMonotonicNow() - startedAt,
      outcome: "failure",
    });
    if (token !== playToken) {
      return;
    }
    haltElement();
    rememberClosed(turnIdValue);
    token = null;
    playing = false;
    mode = "idle";
    segmentBusy = false;
    activeTurnId = null;
    clearQueue();
    onPlaybackError?.(playError);
  }

  function scheduleClip(url, turnIdValue) {
    const playToken = token;
    const startedAt = voiceMonotonicNow();
    let audio;
    try {
      audio = ensureElement();
    } catch (error) {
      failPlayback(error, playToken, turnIdValue, startedAt);
      return;
    }
    const requestedRate = Number(getPlaybackRate?.());
    const playbackRate = Number.isFinite(requestedRate) && requestedRate > 0 ? requestedRate : 1;
    const clip = ++clipSerial;
    let heard = false;
    let clipFinished = false;
    let lastWatchdogPosition = 0;
    clearClipTimers();
    prepareClip(audio, url, playbackRate);
    const sfxEvents = Array.isArray(currentSegment?.sfxTimeline) ? currentSegment.sfxTimeline : [];
    const playedSfx = new Set();
    const checkSfxTimeline = (atEnd = false) => {
      const duration = Number(audio.duration);
      const currentTime = Number(audio.currentTime) || 0;
      for (let index = 0; index < sfxEvents.length; index += 1) {
        if (playedSfx.has(index)) continue;
        const event = sfxEvents[index];
        const position = String(event?.position || "throughout").toLowerCase();
        const rawProgress = Number(event?.progress);
        const progress = Number.isFinite(rawProgress)
          ? Math.max(0, Math.min(1, rawProgress))
          : position === "before" ? 0 : position === "after" ? 1 : null;
        const due = (atEnd && position === "after")
          || progress === 0
          || (progress != null && Number.isFinite(duration) && duration > 0 && currentTime >= duration * progress);
        if (!due) continue;
        playedSfx.add(index);
        try {
          onSfxEvent?.(event, currentSegment, audio);
        } catch {
          /* SFX playback must not break speech playback. */
        }
      }
    };
    if (sfxEvents.length > 0) {
      sfxTimeUpdateHandler = () => checkSfxTimeline(false);
      audio.ontimeupdate = sfxTimeUpdateHandler;
      checkSfxTimeline(false);
    }

    const finishClip = () => {
      if (clipFinished || clip !== clipSerial || token !== playToken) {
        return;
      }
      checkSfxTimeline(true);
      clipFinished = true;
      heard = false;
      clearClipTimers();
      if (currentSegment) onSegmentDelivered?.(currentSegment);
      endOfPlayback(turnIdValue);
      revokeUrl(url);
    };

    const armWatchdog = () => {
      if (clip !== clipSerial || token !== playToken || clipFinished) {
        return;
      }
      const duration = Number(audio.duration);
      const rate = Number(audio.playbackRate) > 0 ? Number(audio.playbackRate) : 1;
      const position = Number.isFinite(Number(audio.currentTime)) ? Number(audio.currentTime) : 0;
      lastWatchdogPosition = position;
      if (watchdogAudio && watchdogListener) {
        watchdogAudio.removeEventListener?.("loadedmetadata", watchdogListener);
        watchdogAudio.removeEventListener?.("durationchange", watchdogListener);
        watchdogAudio = null;
        watchdogListener = null;
      }
      let waitMs = null;
      if (Number.isFinite(duration) && duration > 0) {
        waitMs = Math.ceil((Math.max(0, duration - position) / rate) * 1000) + PLAYBACK_WATCHDOG_SLACK_MS;
      } else if (typeof audio.addEventListener === "function") {
        const onMeta = () => {
          try {
            audio.removeEventListener("loadedmetadata", onMeta);
            audio.removeEventListener("durationchange", onMeta);
          } catch {
            /* ignore */
          }
          if (watchdogListener === onMeta) {
            watchdogListener = null;
            watchdogAudio = null;
          }
          armWatchdog();
        };
        watchdogAudio = audio;
        watchdogListener = onMeta;
        audio.addEventListener("loadedmetadata", onMeta);
        audio.addEventListener("durationchange", onMeta);
        waitMs = UNKNOWN_DURATION_WATCHDOG_MS;
      }
      if (waitMs == null) {
        return;
      }
      clearHandle(watchdogTimer);
      watchdogTimer = scheduleStall?.(() => {
        watchdogTimer = null;
        if (clip !== clipSerial || token !== playToken || clipFinished) return;
        const currentPosition = Number(audio.currentTime);
        if (!audio.ended && Number.isFinite(currentPosition) && currentPosition > lastWatchdogPosition) {
          armWatchdog();
          return;
        }
        if (requirePlaybackEvidence) {
          failPlayback(new Error("The reply audio did not finish."), playToken, turnIdValue, startedAt);
        } else {
          finishClip();
        }
      }, waitMs) ?? null;
    };

    audio.onplaying = () => {
      if (clip === clipSerial && token === playToken) {
        heard = true;
      }
    };
    audio.onended = () => {
      // An ended event left over from the previous sentence arrives before
      // this file has started. Acting on it used to consume the only end,
      // so the real clip never finished and the mic stayed closed.
      if (clip !== clipSerial || token !== playToken || !heard) {
        return;
      }
      finishClip();
    };

    const attemptPlay = (attempt) => {
      if (token !== playToken || !playing || disposed || clip !== clipSerial) {
        return;
      }
      heard = false;
      clearHandle(startTimer);
      startTimer = scheduleStall?.(() => {
        startTimer = null;
        if (token !== playToken || clip !== clipSerial || heard || clipFinished) {
          return;
        }
        failPlayback(new Error("The reply audio did not start."), playToken, turnIdValue, startedAt);
      }, PLAY_START_TIMEOUT_MS) ?? null;
      let pending;
      try {
        pending = audio.play();
      } catch (error) {
        clearHandle(startTimer);
        startTimer = null;
        failPlayback(error, playToken, turnIdValue, startedAt);
        return;
      }
      Promise.resolve(pending).then(
        () => {
          clearHandle(startTimer);
          startTimer = null;
          if (token !== playToken || clip !== clipSerial || clipFinished) {
            return;
          }
          heard = true;
          onAudibleStart?.();
          emitStageEvent({
            event: "voice.stage",
            turnId: turnIdValue,
            stage: "playback.play",
            durationMs: voiceMonotonicNow() - startedAt,
            outcome: "success",
          });
          if (audio.ended && Number(audio.currentTime) > 0) {
            finishClip();
            return;
          }
          // play() resolved but the element is still the previous file's
          // ended state, so this sentence would never reach a real end.
          if (audio.ended && attempt < 1) {
            try {
              audio.load?.();
            } catch {
              /* ignore */
            }
            scheduleRetry?.(() => attemptPlay(attempt + 1));
            return;
          }
          if (audio.ended) {
            failPlayback(new Error("The reply audio did not start."), playToken, turnIdValue, startedAt);
            return;
          }
          armWatchdog();
        },
        (error) => {
          clearHandle(startTimer);
          startTimer = null;
          if (token !== playToken || clip !== clipSerial || clipFinished) {
            return;
          }
          // A src change in the same turn rejects play() once. The file is
          // still the sentence we asked for, so start it again.
          if (error?.name === "AbortError" && attempt < 2 && srcIs(audio, url)) {
            scheduleRetry?.(() => attemptPlay(attempt + 1));
            return;
          }
          failPlayback(error, playToken, turnIdValue, startedAt);
        },
      );
    };
    attemptPlay(0);
  }

  function pump() {
    if (disposed || token == null || mode !== "queue" || segmentBusy) {
      return;
    }
    const next = queue.find((item) => item.index === nextIndex);
    if (!next) {
      if (!queueOpen && queue.length === 0) {
        finishQueue();
        return;
      }
      if (!queueOpen && queue.length > 0) {
        const error = new Error("Voice audio arrived out of order.");
        rememberClosed(activeTurnId);
        clearQueue();
        token = null;
        playing = false;
        mode = "idle";
        activeTurnId = null;
        onPlaybackError?.(error);
      }
      return;
    }
    queue = queue.filter((item) => item !== next);
    nextIndex += 1;
    segmentBusy = true;
    currentUrl = next.url;
    currentSegment = next;
    scheduleClip(next.url, next.turnId);
  }

  function unlock() {
    if (disposed) {
      return;
    }
    let audio;
    try {
      audio = ensureElement();
    } catch {
      return;
    }
    audio.onended = null;
    audio.muted = false;
    audio.volume = 1;
    try {
      audio.src = UNLOCK_SRC;
      const pending = audio.play();
      const finish = () => {
        if (!srcIs(audio, UNLOCK_SRC)) {
          return;
        }
        try {
          audio.pause();
        } catch {
          /* already paused */
        }
      };
      if (pending && typeof pending.then === "function") {
        pending.then(finish, finish);
      } else {
        finish();
      }
    } catch {
      /* the click still created the element */
    }
  }

  function start(url, turnId, text = "") {
    if (disposed || !url) {
      return;
    }
    haltElement();
    clearQueue({ revoke: false });
    token = {};
    playing = true;
    mode = "single";
    queueOpen = false;
    const turnIdValue = turnId ?? null;
    activeTurnId = turnIdValue;
    playbackStartedAt = voiceMonotonicNow();
    currentUrl = url;
    currentSegment = { turnId: turnIdValue, segmentId: `${turnIdValue}:s0`, index: 0, text };
    segmentBusy = true;
    emitStageEvent({
      event: "voice.stage",
      turnId: turnIdValue,
      stage: "playback.start",
      durationMs: 0,
      outcome: "success",
    });
    scheduleClip(url, turnIdValue);
  }

  function enqueueSegment({ url, turnId, segmentId = null, index, text = "", sfxTimeline = [] } = {}) {
    if (disposed || !url || !turnId || !Number.isInteger(index) || index < 0) {
      return false;
    }
    if (closedTurns.includes(turnId)) {
      revokeUrl(url);
      return false;
    }
    if (mode === "single") {
      revokeUrl(url);
      return false;
    }
    if (activeTurnId && turnId !== activeTurnId) {
      revokeUrl(url);
      return false;
    }
    // A finished reply leaves nextIndex on the last sentence. The next reply
    // starts again at 0. Checking before that reset drops the whole answer.
    if (!activeTurnId) {
      nextIndex = 0;
    }
    if (queue.some((item) => item.index === index) || index < nextIndex) {
      revokeUrl(url);
      return false;
    }
    if (!activeTurnId) {
      token = {};
      playing = true;
      mode = "queue";
      queueOpen = true;
      activeTurnId = turnId;
      playbackStartedAt = voiceMonotonicNow();
      nextIndex = 0;
      emitStageEvent({
        event: "voice.stage",
        turnId,
        stage: "playback.start",
        durationMs: 0,
        outcome: "success",
        segmentId,
        segmentIndex: index,
      });
    }
    queue.push({ url, turnId, segmentId, index, text, sfxTimeline: Array.isArray(sfxTimeline) ? sfxTimeline : [] });
    queue.sort((left, right) => left.index - right.index);
    emitStageEvent({
      event: "voice.stage",
      turnId,
      stage: "playback.queue_accept",
      durationMs: voiceMonotonicNow() - (playbackStartedAt || voiceMonotonicNow()),
      outcome: "success",
      segmentId,
      segmentIndex: index,
    });
    pump();
    return true;
  }

  function completeTurn(turnId) {
    if (mode !== "queue" || turnId !== activeTurnId) {
      return;
    }
    queueOpen = false;
    if (!segmentBusy) {
      pump();
    }
  }

  function stop() {
    rememberClosed(activeTurnId);
    token = null;
    playing = false;
    mode = "idle";
    activeTurnId = null;
    haltElement();
    clearQueue();
  }

  function interrupt() {
    rememberClosed(activeTurnId);
    token = null;
    playing = false;
    mode = "idle";
    activeTurnId = null;
    haltElement();
    clearQueue();
  }

  function endOfPlayback(turnId) {
    clearClipTimers();
    if (mode === "queue") {
      if (!playing) {
        return;
      }
      if (turnId && activeTurnId && turnId !== activeTurnId) {
        return;
      }
      segmentBusy = false;
      emitStageEvent({
        event: "voice.stage",
        turnId: activeTurnId,
        stage: "playback.segment_end",
        durationMs: voiceMonotonicNow() - (playbackStartedAt || voiceMonotonicNow()),
        outcome: "success",
      });
      releaseCapacity();
      pump();
      return;
    }
    if (!playing) {
      return;
    }
    playing = false;
    token = null;
    segmentBusy = false;
    emitStageEvent({
      event: "voice.stage",
      turnId: turnId ?? activeTurnId,
      stage: "playback.end",
      durationMs: voiceMonotonicNow() - playbackStartedAt,
      outcome: "success",
    });
    onPlaybackEnded?.();
  }

  function dispose() {
    disposed = true;
    token = null;
    playing = false;
    mode = "idle";
    haltElement();
    clearQueue();
    try {
      audioElement?.remove?.();
    } catch {
      /* already removed */
    }
    audioElement = null;
  }

  function currentTime() {
    return Number(audioElement?.currentTime || 0);
  }

  return {
    start,
    stop,
    interrupt,
    endOfPlayback,
    dispose,
    unlock,
    enqueueSegment,
    completeTurn,
    waitForCapacity,
    queuedCount,
    currentTime,
    isPlaying: () => playing,
  };
}
