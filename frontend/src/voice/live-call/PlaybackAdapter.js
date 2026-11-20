// Live-call playback adapter: owns the phone playback token and phone playback
// orchestration. The shared HTMLAudioElement, ordinary playback queue, SFX
// scheduling, TTS generation and playback-generation infrastructure remain owned
// by ChatWindow.

export function createLiveCallPlaybackAdapter({
  audioElement,
  setAudioUrl,
  getPlaybackRate,
  onPlaybackEnded,
  onPlaybackError,
  scheduleFrame,
} = {}) {
  let token = null;
  let playing = false;
  let disposed = false;

  function pauseElement() {
    const element = audioElement?.();
    if (element && typeof element.pause === "function") {
      try {
        element.pause();
      } catch {
        /* ignore */
      }
    }
  }

  function start(url) {
    if (disposed) {
      return;
    }
    token = {};
    playing = true;
    setAudioUrl?.(url);
    const attempt = () => {
      if (token == null || !playing || disposed) {
        return;
      }
      const element = audioElement?.();
      if (!(element instanceof HTMLAudioElement)) {
        return;
      }
      element.src = url;
      element.muted = false;
      element.volume = 1;
      element.playbackRate = getPlaybackRate?.() ?? 1;
      element.play().catch((playError) => {
        if (token == null) {
          return;
        }
        token = null;
        playing = false;
        onPlaybackError?.(playError);
      });
    };
    scheduleFrame?.(attempt);
  }

  function stop() {
    token = null;
    playing = false;
    pauseElement();
  }

  function interrupt() {
    token = null;
    playing = false;
    pauseElement();
  }

  function endOfPlayback() {
    if (!playing) {
      return;
    }
    playing = false;
    token = null;
    onPlaybackEnded?.();
  }

  function dispose() {
    disposed = true;
    token = null;
    playing = false;
  }

  return { start, stop, interrupt, endOfPlayback, dispose, isPlaying: () => playing };
}
