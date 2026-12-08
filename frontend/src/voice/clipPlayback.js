// One start sequence for chat clips and live-call sentences.
// play() runs only after this assignment has produced its own loadstart,
// loadedmetadata, and canplay. A canplay left over from the previous file
// does not count: it arrives before this load's loadedmetadata.
// Some browsers do not initialize the output device while an element is
// muted. Prime at zero volume instead, seek back to 0, then restore volume.
// A rejected play() is reported and does not advance a queue.

const START_TIMEOUT_MS = 8000;

export function srcMatches(audio, url) {
  if (!audio || !url) return false;
  if (audio.src === url) return true;
  const attribute = typeof audio.getAttribute === "function" ? audio.getAttribute("src") : "";
  return attribute === url;
}

export function releaseBlobUrlLater(url, isStillUsing, delayMs = 2000) {
  const clipUrl = String(url || "");
  if (!clipUrl.startsWith("blob:") || typeof URL?.revokeObjectURL !== "function") return null;
  const timer = setTimeout(() => {
    try {
      if (isStillUsing?.()) return;
      URL.revokeObjectURL(clipUrl);
    } catch {
      /* already released */
    }
  }, delayMs);
  timer.unref?.();
  return timer;
}

export function beginClipPlayback(audio, url, {
  playbackRate = 1,
  isCurrent = () => true,
  onResolved,
  onRejected,
  timeoutMs = START_TIMEOUT_MS,
} = {}) {
  if (!audio || !url) return () => {};

  try {
    audio.__voxisCancelClip?.();
  } catch {
    /* the previous start already finished */
  }

  let cancelled = false;
  let settled = false;
  let assigned = false;
  let loadStarted = false;
  let sawMetadata = false;
  let opened = false;
  let playAttempts = 0;
  let revealed = false;
  const listeners = [];
  let timeoutId = null;

  function detach() {
    if (timeoutId != null) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    for (const [type, handler] of listeners) {
      try {
        audio.removeEventListener(type, handler);
      } catch {
        /* element is already gone */
      }
    }
    listeners.length = 0;
    if (audio.__voxisCancelClip === cancel) {
      audio.__voxisCancelClip = null;
    }
  }

  function alive() {
    return !cancelled && !settled && isCurrent() && srcMatches(audio, url);
  }

  function cleanupPrime() {
    audio.__voxisPriming = false;
    try {
      audio.muted = false;
      audio.volume = 1;
    } catch {
      /* element is already gone */
    }
  }

  function finish() {
    // A replaced start still owns its play() promise. When that promise
    // settles it must not raise the volume or clear priming on the clip
    // that now owns this element, or the new clip becomes audible mid-file.
    const superseded = audio.__voxisCancelClip != null && audio.__voxisCancelClip !== cancel;
    settled = true;
    detach();
    if (!superseded) cleanupPrime();
  }

  function fail(error) {
    if (!alive()) {
      finish();
      return;
    }
    finish();
    onRejected?.(error);
  }

  function cancel() {
    cancelled = true;
    finish();
  }

  function listen(type, handler) {
    audio.addEventListener(type, handler);
    listeners.push([type, handler]);
  }

  function seekTo(time, requireStart, done) {
    if (!alive()) return;
    let settledSeek = false;
    let retries = 0;
    const finishSeek = () => {
      if (settledSeek) return;
      settledSeek = true;
      done();
    };
    const atTarget = () => {
      const landed = Number(audio.currentTime);
      if (!Number.isFinite(landed)) return false;
      if (requireStart) return landed < 0.05;
      return Math.abs(landed - Number(time)) <= 0.05;
    };
    const onSeeked = () => {
      detachSeek();
      if (!alive()) return;
      if (!atTarget()) {
        fail(new Error("The clip did not return to the start."));
        return;
      }
      finishSeek();
    };
    const detachSeek = () => {
      try {
        audio.removeEventListener("seeked", onSeeked);
      } catch {
        /* element is already gone */
      }
      const index = listeners.findIndex((entry) => entry[1] === onSeeked);
      if (index >= 0) listeners.splice(index, 1);
    };
    listen("seeked", onSeeked);
    let moved = false;
    try {
      const before = Number(audio.currentTime);
      audio.currentTime = time;
      const after = Number(audio.currentTime);
      moved = audio.seeking === true
        || (Number.isFinite(before) && Number.isFinite(after) && Math.abs(after - before) > 0.0001);
    } catch {
      detachSeek();
      if (atTarget()) finishSeek();
      else fail(new Error("The clip did not return to the start."));
      return;
    }
    if (settledSeek) return;
    if (!moved) {
      // Setting currentTime on a clip that is still at the previous file's
      // playhead can be ignored. Treating that as success starts the new
      // clip in the middle, so the reply only plays its second half.
      if (atTarget()) {
        detachSeek();
        finishSeek();
        return;
      }
      if (retries < 1 && typeof audio.load === "function") {
        retries += 1;
        const onMeta = () => {
          try {
            audio.removeEventListener("loadedmetadata", onMeta);
          } catch {
            /* element is already gone */
          }
          const index = listeners.findIndex((entry) => entry[1] === onMeta);
          if (index >= 0) listeners.splice(index, 1);
          if (!alive() || settledSeek) return;
          try {
            audio.currentTime = time;
          } catch {
            /* the seeked listener still owns a real seek */
          }
          if (audio.seeking === true) return;
          if (!atTarget()) {
            detachSeek();
            fail(new Error("The clip did not return to the start."));
            return;
          }
          detachSeek();
          finishSeek();
        };
        listen("loadedmetadata", onMeta);
        try {
          audio.load();
        } catch {
          detachSeek();
          fail(new Error("The clip did not return to the start."));
        }
        return;
      }
      detachSeek();
      fail(new Error("The clip did not return to the start."));
      return;
    }
  }

  // Playhead already at 0 does not produce a seek. Nudge off zero so the
  // following seek back to 0 is a real one and the first sample is presented.
  function rewindToStart(done) {
    if (!alive()) return;
    const position = Number(audio.currentTime);
    if (Number.isFinite(position) && position >= 0.001) {
      seekTo(0, true, done);
      return;
    }
    const duration = Number(audio.duration);
    const cap = Number.isFinite(duration) && duration > 0.08 ? duration : 0.3;
    const nudge = Math.min(0.05, cap / 2);
    if (!(nudge >= 0.001)) {
      done();
      return;
    }
    seekTo(nudge, false, () => {
      if (!alive()) return;
      seekTo(0, true, done);
    });
  }

  function startPlayback() {
    if (!alive()) return;
    playAttempts += 1;
    const reveal = !revealed;
    if (reveal) {
      audio.__voxisPriming = true;
      // Keep the media/output pipeline active without sending audible samples.
      // The muted flag can prevent some browsers from opening the output device.
      audio.muted = false;
      audio.volume = 0;
    }
    let pending;
    try {
      pending = audio.play();
    } catch (error) {
      cleanupPrime();
      fail(error);
      return;
    }
    Promise.resolve(pending).then(
      () => {
        if (!alive()) {
          finish();
          return;
        }
        if (!reveal) {
          finish();
          onResolved?.();
          return;
        }
        revealed = true;
        rewindToStart(() => {
          if (!alive()) {
            finish();
            return;
          }
          cleanupPrime();
          if (audio.paused) {
            startPlayback();
            return;
          }
          finish();
          onResolved?.();
        });
      },
      (error) => {
        if (!alive()) {
          finish();
          return;
        }
        // Assigning src rejects the in-flight play() once. The file is still
        // the clip we just prepared, so start that same play again.
        if (error?.name === "AbortError" && playAttempts < 2) {
          startPlayback();
          return;
        }
        cleanupPrime();
        fail(error);
      },
    );
  }

  function openPlayback() {
    if (!alive()) return;
    const position = Number(audio.currentTime);
    // Playing from the previous file's end fires ended and skips this clip.
    if (audio.ended === true || (Number.isFinite(position) && position >= 0.001)) {
      seekTo(0, true, () => {
        if (!alive()) return;
        startPlayback();
      });
      return;
    }
    startPlayback();
  }

  listen("loadstart", () => {
    if (!assigned || !srcMatches(audio, url)) return;
    loadStarted = true;
  });
  listen("loadedmetadata", () => {
    if (!loadStarted || !srcMatches(audio, url)) return;
    sawMetadata = true;
  });
  listen("canplay", () => {
    if (opened || !sawMetadata || !srcMatches(audio, url)) return;
    opened = true;
    openPlayback();
  });

  // Chat's onError and onPause sit on this element. The reset that clears the
  // previous file must not revoke the new clip or mark it finished.
  audio.__voxisPriming = true;
  audio.muted = true;
  try {
    audio.pause();
  } catch {
    /* not playing yet */
  }
  // Clear the previous file's ended flag before assigning the next one.
  // Do not set src to "" — Chrome treats that as the current page.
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
  audio.volume = 1;
  audio.preload = "auto";
  const rate = Number(playbackRate);
  audio.playbackRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
  assigned = true;
  audio.src = url;

  timeoutId = setTimeout(() => {
    timeoutId = null;
    fail(new Error("The clip did not become ready to play."));
  }, timeoutMs);
  timeoutId.unref?.();

  audio.__voxisCancelClip = cancel;
  return cancel;
}
