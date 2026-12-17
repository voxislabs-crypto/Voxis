// Live-call capture adapter: owns the phone SpeechRecognition lifecycle.
// Turn policy, endpointing, and brain-turn ownership live in
// VoiceSessionCoordinator; playback audio ownership lives in ChatWindow.

const PHONE_RECOGNITION_RESTART_DELAY_MS = 50;

export function createLiveCallCaptureAdapter({
  onTranscript,
  onError,
  onStatus,
  active,
  playing,
  hearing,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
} = {}) {
  let recognition = null;
  let restartTimer = null;
  let held = false;
  let paused = false;
  let muted = false;
  let disposed = false;

  function clearRestartTimer() {
    if (restartTimer != null) {
      clearTimer(restartTimer);
      restartTimer = null;
    }
  }

  function getHearing() {
    const handle = typeof hearing === "function" ? hearing() : hearing;
    return handle || null;
  }

  function stopRecognition({ abort = false } = {}) {
    const target = recognition;
    recognition = null;
    if (!target) {
      return;
    }
    try {
      if (abort) {
        target.abort();
      } else {
        target.stop();
      }
    } catch {
      /* ignore teardown errors */
    }
  }

  function start() {
    if (disposed || held || paused || muted || recognition || !active?.()) {
      return;
    }

    const SpeechRecognition = typeof window !== "undefined" ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
    if (!SpeechRecognition) {
      stopRecognition({ abort: false });
      held = false;
      paused = false;
      onStatus?.({ type: "error", message: "Speech recognition is not supported in this browser." });
      return;
    }

    const instance = new SpeechRecognition();
    instance.continuous = true;
    instance.interimResults = true;
    instance.lang = "en-US";

    instance.onresult = (event) => {
      if (held || paused || muted || playing?.() || !active?.()) {
        return;
      }
      // isFinal from the browser means the current phrase stabilized, not that
      // the user finished. Keep collecting until the silence timer ends the turn.
      onTranscript?.(event.results);
    };

    instance.onerror = (event) => {
      const code = String(event?.error || "").toLowerCase();
      if (code === "not-allowed" || code === "service-not-allowed" || code === "audio-capture") {
        stopRecognition({ abort: false });
        held = false;
        paused = false;
        onStatus?.({
          type: "error",
          message: code === "audio-capture"
            ? "No usable microphone was found. Check your input device and try again."
            : "Microphone access is blocked. Allow mic permission in this browser and try again.",
        });
        onError?.(event);
      }
    };

    instance.onend = () => {
      const currentHearing = getHearing();
      if (!paused && !muted && !playing?.()) {
        currentHearing?.finishSegment?.();
      }
      if (recognition === instance) {
        recognition = null;
      }
      if (!active?.() || held || paused || muted || playing?.()) {
        return;
      }
      restartTimer = setTimer(() => {
        restartTimer = null;
        start();
      }, PHONE_RECOGNITION_RESTART_DELAY_MS);
    };

    recognition = instance;
    try {
      instance.start();
      getHearing()?.resumeListening?.();
    } catch {
      stopRecognition({ abort: false });
      held = false;
      paused = false;
      onStatus?.({ type: "error", message: "Unable to start microphone capture in this browser." });
    }
  }

  function hold() {
    held = true;
    paused = true;
    clearRestartTimer();
    getHearing()?.reset?.();
    stopRecognition({ abort: true });
  }

  function release() {
    held = false;
    paused = false;
    start();
  }

  // Mute stops transcript delivery entirely and drops any buffered speech.
  // Recognition is aborted (not just ignored) so the browser cannot accumulate
  // audio for a later unmute. Unmute restarts recognition from a clean buffer.
  function setMuted(nextMuted) {
    const next = Boolean(nextMuted);
    if (next === muted) {
      return muted;
    }
    muted = next;
    if (next) {
      clearRestartTimer();
      getHearing()?.reset?.();
      stopRecognition({ abort: true });
    } else if (!held && !paused) {
      start();
    }
    return muted;
  }

  function stop() {
    clearRestartTimer();
    stopRecognition({ abort: false });
    held = false;
    paused = false;
    muted = false;
  }

  function abort() {
    clearRestartTimer();
    stopRecognition({ abort: true });
  }

  function dispose() {
    disposed = true;
    clearRestartTimer();
    stopRecognition({ abort: false });
    held = false;
    paused = false;
    muted = false;
  }

  return {
    start,
    stop,
    hold,
    release,
    abort,
    dispose,
    setMuted,
    isHeld: () => held,
    isPaused: () => paused,
    isMuted: () => muted,
  };
}
