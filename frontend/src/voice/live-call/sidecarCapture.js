// Optional live-call capture. The browser recognizer stays the default.
// This module does not start the sidecar. The process is assumed to be
// listening on ws://127.0.0.1:8765 before the call begins.

export const SIDECAR_WS_URL = "ws://127.0.0.1:8765";
export const SIDECAR_SAMPLE_RATE = 16000;
const SEND_BUFFER_LIMIT = 256 * 1024;
// One minute of 16 kHz mono s16le. Longer than a live-call turn needs to be.
const MAX_UTTERANCE_PCM_BYTES = SIDECAR_SAMPLE_RATE * 2 * 60;

export function pcm16ToWav(chunks, sampleRate = SIDECAR_SAMPLE_RATE) {
  const parts = [];
  let bytes = 0;
  for (const chunk of chunks || []) {
    if (!chunk || !chunk.byteLength) continue;
    const view = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    const even = view.byteLength - (view.byteLength % 2);
    if (even <= 0) continue;
    const slice = even === view.byteLength ? view : view.subarray(0, even);
    if (bytes + slice.byteLength > MAX_UTTERANCE_PCM_BYTES) {
      const room = MAX_UTTERANCE_PCM_BYTES - bytes;
      const fitted = room - (room % 2);
      if (fitted <= 0) break;
      parts.push(slice.subarray(0, fitted));
      bytes += fitted;
      break;
    }
    parts.push(slice);
    bytes += slice.byteLength;
  }
  const buffer = new ArrayBuffer(44 + bytes);
  const view = new DataView(buffer);
  const write = (offset, text) => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index));
    }
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + bytes, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, bytes, true);
  const out = new Uint8Array(buffer);
  let offset = 44;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return buffer;
}

function viteEnv() {
  const env = import.meta.env;
  return env && typeof env === "object" ? env : {};
}

export function liveCallUsesSidecar(env = viteEnv()) {
  const raw = String(env?.VITE_LIVE_CALL_SIDECAR ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "on";
}

export function routeSidecarMessage(raw, handlers = {}) {
  if (typeof raw !== "string" || !raw) {
    return;
  }
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return;
  }
  const name = event?.event;
  if (name === "ready") {
    handlers.onReady?.(event);
  } else if (name === "speech_start") {
    handlers.onSpeechStart?.(event);
  } else if (name === "partial") {
    handlers.onPartial?.(event);
  } else if (name === "endpoint") {
    handlers.onEndpoint?.(event);
  } else if (name === "error") {
    handlers.onError?.(event);
  }
}

function microphoneMessage(error) {
  const name = String(error?.name || "");
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Microphone access is blocked. Allow mic permission in this browser and try again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "No usable microphone was found. Check your input device and try again.";
  }
  return "Unable to open the microphone for the live call.";
}

export async function openSidecarMicrophone({ onPcm, targetRate = SIDECAR_SAMPLE_RATE } = {}) {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Microphone access is not available in this browser.");
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: { ideal: 1 },
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });
  let context = null;
  try {
    context = new AudioContext();
    const source = context.createMediaStreamSource(stream);
    await context.audioWorklet.addModule(new URL("./sidecarPcmWorklet.js", import.meta.url));
    const node = new AudioWorkletNode(context, "sidecar-pcm", {
      processorOptions: { targetRate },
    });
    node.port.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        onPcm?.(event.data);
      }
    };
    // A silent destination keeps the worklet pulling without playing the mic.
    const mute = context.createGain();
    mute.gain.value = 0;
    source.connect(node);
    node.connect(mute);
    mute.connect(context.destination);
    if (context.state === "suspended") {
      await context.resume();
    }
    return {
      stop() {
        try { node.disconnect(); } catch { /* already stopped */ }
        try { source.disconnect(); } catch { /* already stopped */ }
        try { mute.disconnect(); } catch { /* already stopped */ }
        for (const track of stream.getTracks()) {
          track.stop();
        }
        context.close().catch(() => {});
      },
    };
  } catch (error) {
    for (const track of stream.getTracks()) {
      track.stop();
    }
    context?.close().catch(() => {});
    throw error;
  }
}

export function createSidecarCaptureAdapter({
  url = SIDECAR_WS_URL,
  onSpeechStart,
  onPartial,
  onEndpoint,
  onError,
  onStatus,
  active,
  createSocket = (address) => new WebSocket(address),
  openMicrophone = openSidecarMicrophone,
} = {}) {
  let socket = null;
  let microphone = null;
  let generation = 0;
  let disposed = false;
  let closing = false;
  let reported = false;
  // null until speech_start. Endpoint turns the captured frames into a wav
  // for Fish Transcribe 2 Pro and then waits for the next phrase.
  let utterancePcm = null;

  function copyPcm(frame) {
    if (!Array.isArray(utterancePcm) || !frame?.byteLength) return;
    const view = new Uint8Array(frame.slice(0));
    let used = 0;
    for (const chunk of utterancePcm) used += chunk.byteLength;
    if (used >= MAX_UTTERANCE_PCM_BYTES) return;
    utterancePcm.push(view);
  }

  function fail(message) {
    if (reported || disposed || closing) {
      return;
    }
    reported = true;
    onStatus?.({ type: "error", message });
    onError?.(new Error(message));
  }

  function openSocket(token) {
    const next = createSocket(url);
    next.binaryType = "arraybuffer";
    next.onmessage = (message) => {
      if (token !== generation || typeof message?.data !== "string") {
        return;
      }
      routeSidecarMessage(message.data, {
        onSpeechStart: (event) => {
          utterancePcm = [];
          onSpeechStart?.(event);
        },
        onPartial,
        onEndpoint: (event) => {
          const frames = utterancePcm;
          utterancePcm = null;
          const wav = frames?.length ? pcm16ToWav(frames) : null;
          onEndpoint?.({
            ...event,
            ...(wav && wav.byteLength > 44 ? { wav } : {}),
          });
        },
        onError: (event) => fail(event?.message || "The live-audio sidecar reported an error."),
      });
    };
    return next;
  }

  function waitUntilOpen(next) {
    if (next.readyState === 1) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      next.onopen = () => {
        if (settled) {
          return;
        }
        settled = true;
        resolve();
      };
      next.onerror = () => {
        if (settled) {
          return;
        }
        settled = true;
        reject(new Error("unreachable"));
      };
      next.onclose = () => {
        if (settled) {
          return;
        }
        settled = true;
        reject(new Error("closed"));
      };
    });
  }

  async function start() {
    if (disposed || socket || microphone || (active && !active())) {
      return;
    }
    const token = ++generation;
    closing = false;
    reported = false;
    let next = null;
    try {
      next = openSocket(token);
      socket = next;
      await waitUntilOpen(next);
    } catch {
      if (socket === next) {
        socket = null;
      }
      try { next?.close?.(); } catch { /* ignore */ }
      if (token === generation && !disposed) {
        fail(`The live-audio sidecar is not running at ${url}. Start it, then try the call again.`);
      }
      return;
    }
    if (token !== generation || disposed || (active && !active())) {
      try { next.close(); } catch { /* ignore */ }
      if (socket === next) {
        socket = null;
      }
      return;
    }
    next.onerror = () => {
      if (token !== generation) {
        return;
      }
      fail(`The live-audio sidecar is not running at ${url}. Start it, then try the call again.`);
    };
    next.onclose = () => {
      if (token !== generation || closing || disposed) {
        return;
      }
      fail("The live-audio sidecar closed the connection.");
    };
    try {
      microphone = await openMicrophone({
        onPcm(frame) {
          if (token !== generation || !socket || socket.readyState !== 1) {
            return;
          }
          if (socket.bufferedAmount > SEND_BUFFER_LIMIT) {
            return;
          }
          copyPcm(frame);
          socket.send(frame);
        },
      });
    } catch (error) {
      if (token === generation && !disposed) {
        fail(microphoneMessage(error));
      }
      stop();
      return;
    }
    if (token !== generation || disposed || (active && !active())) {
      stop();
    }
  }

  function stop() {
    generation += 1;
    closing = true;
    const current = socket;
    socket = null;
    const openMic = microphone;
    microphone = null;
    try { current?.close(); } catch { /* ignore */ }
    openMic?.stop?.();
  }

  return {
    start,
    stop,
    // Playback must not close this mic. Barge-in is a speech_start event.
    hold() {},
    release() {},
    abort() {
      stop();
    },
    dispose() {
      disposed = true;
      stop();
    },
    isHeld: () => false,
    isPaused: () => false,
  };
}
