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
    if (disposed || held || recognition || !active?.()) {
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
      if (held || paused || playing?.() || !active?.()) {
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
      if (!paused && !playing?.()) {
        currentHearing?.finishSegment?.();
      }
      if (recognition === instance) {
        recognition = null;
      }
      if (!active?.() || held || paused || playing?.()) {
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

  function stop() {
    clearRestartTimer();
    stopRecognition({ abort: false });
    held = false;
    paused = false;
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
  }

  return {
    start,
    stop,
    hold,
    release,
    abort,
    dispose,
    isHeld: () => held,
    isPaused: () => paused,
  };
}
