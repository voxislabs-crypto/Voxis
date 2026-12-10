// Minimal in-memory diagnostic stage emitter for live-call latency instrumentation.
// Inert by default; failures inside listeners are swallowed so telemetry can never
// break a live-call turn. Events intentionally carry stage, elapsed durations, monotonic timestamp, and outcome only —
// no transcripts, responses, audio, or persona content.

const listeners = new Set();
let enabled = false;

export function onVoiceStage(listener) {
  if (typeof listener === "function") {
    listeners.add(listener);
  }
  return () => {
    listeners.delete(listener);
  };
}

export function enableVoiceStage() {
  enabled = true;
}

export function disableVoiceStage() {
  enabled = false;
}

export function emitVoiceStage(event) {
  if (!enabled || !event || typeof event.event !== "string") {
    return;
  }
  const timestampedEvent = Number.isFinite(event.timestampMs)
    ? event
    : { ...event, timestampMs: voiceMonotonicNow() };
  for (const listener of Array.from(listeners)) {
    try {
      listener(timestampedEvent);
    } catch {
      /* telemetry must never break the pipeline */
    }
  }
}

// Monotonic clock for elapsed-duration measurements.
export function voiceMonotonicNow() {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}
