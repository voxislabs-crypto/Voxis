// Machine-readable contract for progressive live-call turns.
// Backend and frontend both import this module. Neither side invents event names.
//
// Transport: one POST /voice-turn response, chunked HTTP, one JSON object per line
// (application/x-ndjson). The client asks with { stream: true }. If that field is
// absent, or VOICE_TURN_STREAM=false, the handler keeps the legacy JSON + WAV URL.
// WebSockets and WebRTC are intentionally not part of this contract.
//
// A line is one envelope. Ordering is the TCP order of sequence numbers.
// Stages stay distinct: a text_segment is not audio, an audio_segment is not
// playback, and turn_complete is not "the speaker has finished."

export const VOICE_TURN_STREAM_MEDIA_TYPE = "application/x-ndjson; charset=utf-8";

export const VOICE_TURN_QUEUE_CAPACITY = 2;

export const VOICE_TURN_STREAM_EVENTS = Object.freeze([
  "turn_started",
  "text_delta",
  "text_segment",
  "audio_segment",
  "segment_complete",
  "turn_complete",
  "cancelled",
  "error",
]);

export const VOICE_TURN_TERMINAL_EVENTS = Object.freeze([
  "turn_complete",
  "cancelled",
  "error",
]);

// Piper baseline. Playback does not assume this rate: each audio_segment is a
// complete file and the WAV header, when present, carries the real format.
// en_US-amy-medium and the other Piper medium voices used here are 22050 Hz,
// mono, signed 16-bit PCM. Adapters that already emit another container pass
// that container through; the client plays contentType and does not transcode.
export const VOICE_TURN_AUDIO_CONTRACT = Object.freeze({
  representation: "base64",
  independentlyPlayable: true,
  headerIncluded: true,
  joinRequired: false,
  baseline: Object.freeze({
    container: "wav",
    codec: "pcm_s16le",
    contentType: "audio/wav",
    channels: 1,
    bitDepth: 16,
    sampleRateHz: 22050,
    sampleRateSource: "wav-fmt-chunk",
  }),
});

const ENVELOPE_FIELDS = Object.freeze({
  turnId: "Id of this conversational turn. Required on every event.",
  segmentId: "Id of one speech segment, or null when the event is not segment-scoped.",
  sequence: "Monotonic event order for this turn, starting at 1. Gaps are loss. A lower sequence is stale.",
  event: "One of VOICE_TURN_STREAM_EVENTS.",
  timestamp: "Server clock in epoch milliseconds when the event object was created.",
  payload: "Event-specific object. Never carries prompts, credentials, or telemetry audio dumps.",
});

function eventSemantics(definition) {
  return Object.freeze(definition);
}

export const VOICE_TURN_STREAM_CONTRACT = Object.freeze({
  name: "voxis-voice-turn-stream",
  version: 1,
  transport: Object.freeze({
    kind: "chunked-http-ndjson",
    method: "POST",
    path: "/voice-turn",
    requestField: "stream",
    requestValue: true,
    disableEnv: "VOICE_TURN_STREAM=false",
    mediaType: VOICE_TURN_STREAM_MEDIA_TYPE,
    framing: "One JSON envelope per line, UTF-8, terminated by \\n. Blank lines are ignored.",
    connectionStart: "The handler writes turn_started after the persona prompt is prepared and before the first LLM token is consumed.",
    connectionEnd: "A terminal event is written and the response is ended. Client disconnect aborts the turn.",
    clientDisconnect: "Closing the POST aborts LLM reads, drops queued synthesis, writes cancelled when the socket still accepts a line, and does not persist a completed reply.",
    deliveryTracking: "Live calls request deliveryTracking:true and POST each fully played segment index to /voice-turn/delivery. Only acknowledged segments enter assistant history; generation completion alone does not mark them complete.",
    notUsed: Object.freeze(["websocket", "webrtc", "sse"]),
    whyNotSse: "Audio segments are complete binary files. NDJSON carries one base64 file per line on the POST this path already uses. SSE would add a second framing layer without a playback benefit.",
  }),
  envelope: ENVELOPE_FIELDS,
  queueCapacity: VOICE_TURN_QUEUE_CAPACITY,
  queuePolicy: Object.freeze({
    bound: VOICE_TURN_QUEUE_CAPACITY,
    counts: "Segments accepted for synthesis but not yet written as audio_segment, including the one currently inside TTS.",
    whenFull: "The LLM token callback stops pulling until a segment is delivered or the turn is cancelled. Token text already inside the speech segmenter stays under the segmenter's length cap.",
    playback: "The client stops reading the body while it holds queueCapacity audio segments that are playing or waiting. That backs up the socket, the server write waits for drain, and synthesis stops accepting work.",
    discard: "Conversational audio is not dropped to free memory. Cancellation invalidates the queue instead.",
    order: "audio_segment and playback follow segment index, not arrival time alone.",
    lateWork: "A segment whose turn is cancelled is not written and is not replayed on a later turn.",
  }),
  audio: VOICE_TURN_AUDIO_CONTRACT,
  stages: Object.freeze([
    "llm",
    "segment",
    "speech_prep",
    "speech_packet",
    "prosody",
    "tts",
    "delivery",
    "playback_queue",
    "playback",
    "turn_complete",
  ]),
  events: Object.freeze({
    turn_started: eventSemantics({
      once: true,
      terminal: false,
      recoverable: false,
      requiredPayload: Object.freeze(["queueCapacity"]),
      optionalPayload: Object.freeze(["audio"]),
      order: "First event for the turn.",
      missing: "The client treats the turn as failed and does not play later audio.",
      duplicate: "A second turn_started after any accepted event is rejected.",
      delayed: "Ignored once another event for this turn was accepted.",
    }),
    text_delta: eventSemantics({
      once: "zero or more per turn",
      terminal: false,
      recoverable: false,
      requiredPayload: Object.freeze(["text"]),
      order: "During generation, before the corresponding speech segment.",
      missing: "The draft may be incomplete; playback remains governed by audio segments.",
      duplicate: "Duplicate sequence numbers are ignored.",
      delayed: "Ignored after the turn is terminal.",
    }),
    text_segment: eventSemantics({
      once: "once per segment index",
      terminal: false,
      recoverable: false,
      requiredPayload: Object.freeze(["index", "text"]),
      order: "Before audio_segment and segment_complete for the same index. A later index may be emitted before the previous index's audio.",
      missing: "The matching audio_segment is rejected and playback stops at the hole when the turn ends.",
      duplicate: "Same index is ignored.",
      delayed: "An index below the highest accepted text index is ignored.",
    }),
    audio_segment: eventSemantics({
      once: "once per segment index",
      terminal: false,
      recoverable: false,
      requiredPayload: Object.freeze([
        "index",
        "contentType",
        "encoding",
        "audioBase64",
        "byteLength",
        "independentlyPlayable",
        "headerIncluded",
      ]),
      optionalPayload: Object.freeze(["sampleRate", "channels", "bitDepth", "sfxTimeline"]),
      order: "After text_segment for the same index, and after audio_segment for every lower index.",
      missing: "Playback does not skip ahead. The turn ends in error if the hole is still open at turn_complete.",
      duplicate: "Same index is ignored and is not played twice.",
      delayed: "Held by the playback queue until every lower index has started, then played. Never spliced into an earlier turn.",
    }),
    segment_complete: eventSemantics({
      once: "once per segment index",
      terminal: false,
      recoverable: false,
      requiredPayload: Object.freeze(["index"]),
      order: "After audio_segment for the same index. Does not mean the segment has played.",
      missing: "Playback still uses the audio_segment. Completion is a synthesis acknowledgement, not a playback gate.",
      duplicate: "Ignored.",
      delayed: "Ignored after the turn is terminal.",
    }),
    turn_complete: eventSemantics({
      once: true,
      terminal: true,
      recoverable: false,
      requiredPayload: Object.freeze(["text", "segmentCount"]),
      optionalPayload: Object.freeze([
        "personalityId",
        "personalityName",
        "model",
        "moodState",
        "moodLabel",
        "emotionFrame",
        "timing",
      ]),
      order: "After every segment_complete the server successfully delivered. With delivery tracking, this does not acknowledge playback.",
      missing: "The client must not invent a completed reply. Buffered audio for an unterminated turn is dropped on cancel or error.",
      duplicate: "Ignored.",
      delayed: "Ignored if cancelled or error was already accepted.",
    }),
    cancelled: eventSemantics({
      once: true,
      terminal: true,
      recoverable: false,
      requiredPayload: Object.freeze(["reason", "deliveredSegments"]),
      order: "No further audio from this turn is playable. reason is client_disconnect or aborted.",
      missing: "A dropped connection is treated as cancellation even if this line never arrives.",
      duplicate: "Ignored. Cleanup is idempotent.",
      delayed: "Ignored after turn_complete. Does not delete a reply that already completed.",
    }),
    error: eventSemantics({
      once: true,
      terminal: true,
      recoverable: false,
      requiredPayload: Object.freeze(["message", "stage", "recoverable", "deliveredSegments"]),
      optionalPayload: Object.freeze(["segmentIndex"]),
      order: "Ends the turn. Already queued audio is cleared. The reply is not persisted as complete.",
      missing: "A socket failure follows the same client path as error.",
      duplicate: "Ignored.",
      delayed: "Ignored after another terminal event.",
    }),
  }),
  clientRules: Object.freeze([
    "Ignore events whose turnId is not the active turn.",
    "Ignore a sequence lower than or equal to the last accepted sequence.",
    "Ignore every event after the first accepted terminal event.",
    "Play audio_segment payloads as standalone files of payload.contentType. Do not strip headers or concatenate PCM.",
    "Start playback on the first playable segment. Hold the microphone until that turn's queue drains and no further segment is expected.",
    "With delivery tracking, acknowledge each fully played segment in order; one history row grows from partial to complete.",
    "A cancelled or errored turn is not a completed assistant message.",
  ]),
});

export function createVoiceTurnStreamEvent({
  turnId,
  segmentId = null,
  sequence,
  event,
  timestamp = Date.now(),
  payload = {},
} = {}) {
  if (!turnId || typeof turnId !== "string") {
    throw new TypeError("voice turn event requires turnId.");
  }
  if (!Number.isInteger(sequence) || sequence <= 0) {
    throw new TypeError("voice turn event requires a positive sequence.");
  }
  if (!VOICE_TURN_STREAM_EVENTS.includes(event)) {
    throw new TypeError(`Unknown voice turn event: ${event}`);
  }
  return {
    turnId,
    segmentId,
    sequence,
    event,
    timestamp,
    payload: payload && typeof payload === "object" ? payload : {},
  };
}

export function encodeVoiceTurnNdjson(event) {
  return `${JSON.stringify(event)}\n`;
}

export function parseVoiceTurnNdjsonLine(line) {
  const trimmed = String(line || "").trim();
  if (!trimmed) {
    return null;
  }
  return JSON.parse(trimmed);
}

const SEGMENT_EVENTS = new Set(["text_segment", "audio_segment", "segment_complete"]);

export function createVoiceTurnEventReducer(expectedTurnId) {
  let lastSequence = 0;
  let sawTurnStart = false;
  let terminal = false;
  let highestTextIndex = -1;
  const textIndexes = new Set();
  const audioIndexes = new Set();
  const completeIndexes = new Set();

  return function reduceVoiceTurnEvent(event) {
    if (!event || typeof event !== "object" || typeof event.event !== "string") {
      return { accept: false, reason: "malformed" };
    }
    if (!expectedTurnId || event.turnId !== expectedTurnId) {
      return { accept: false, reason: "stale_turn" };
    }
    if (terminal) {
      return { accept: false, reason: "after_terminal" };
    }
    if (!VOICE_TURN_STREAM_EVENTS.includes(event.event)) {
      return { accept: false, reason: "malformed" };
    }
    if (!Number.isInteger(event.sequence) || event.sequence <= 0) {
      return { accept: false, reason: "malformed" };
    }
    if (event.sequence <= lastSequence) {
      return { accept: false, reason: "duplicate" };
    }
    if (event.event === "turn_started" && sawTurnStart) {
      return { accept: false, reason: "duplicate" };
    }
    if (event.event === "text_delta" && typeof event.payload?.text !== "string") {
      return { accept: false, reason: "malformed" };
    }
    if (event.event !== "turn_started" && !sawTurnStart && event.event !== "cancelled" && event.event !== "error") {
      return { accept: false, reason: "before_start" };
    }

    let index = null;
    if (SEGMENT_EVENTS.has(event.event)) {
      index = event.payload?.index;
      if (!Number.isInteger(index) || index < 0) {
        return { accept: false, reason: "malformed" };
      }
      if (event.event === "text_segment") {
        if (textIndexes.has(index) || index < highestTextIndex) {
          return { accept: false, reason: "duplicate" };
        }
        if (typeof event.payload?.text !== "string" || !event.payload.text.trim()) {
          return { accept: false, reason: "malformed" };
        }
      }
      if (event.event === "audio_segment") {
        if (audioIndexes.has(index) || !textIndexes.has(index)) {
          return { accept: false, reason: audioIndexes.has(index) ? "duplicate" : "audio_before_text" };
        }
        if (event.payload?.encoding !== "base64" || typeof event.payload?.audioBase64 !== "string") {
          return { accept: false, reason: "malformed" };
        }
      }
      if (event.event === "segment_complete" && (!audioIndexes.has(index) || completeIndexes.has(index))) {
        return { accept: false, reason: completeIndexes.has(index) ? "duplicate" : "complete_before_audio" };
      }
    }

    lastSequence = event.sequence;
    if (event.event === "turn_started") {
      sawTurnStart = true;
    }
    if (event.event === "text_segment") {
      textIndexes.add(index);
      highestTextIndex = Math.max(highestTextIndex, index);
    }
    if (event.event === "audio_segment") {
      audioIndexes.add(index);
    }
    if (event.event === "segment_complete") {
      completeIndexes.add(index);
    }
    if (VOICE_TURN_TERMINAL_EVENTS.includes(event.event)) {
      terminal = true;
    }
    return { accept: true, reason: "ok", terminal };
  };
}

function readAscii(bytes, offset, length) {
  let text = "";
  for (let index = 0; index < length; index += 1) {
    text += String.fromCharCode(bytes[offset + index]);
  }
  return text;
}

// Fish Audio's Gateway WAV sets a chunk size near 0xFFFFFFFF (about 4GB) while
// the file itself is only the spoken PCM. Chrome then stops pumping the
// renderer and the tab dies with RESULT_CODE_HUNG. A header is safe to hand
// to the audio element only when it is a plain PCM WAV whose sizes match the
// bytes we actually have.
const PCM_WAV_HEADER_BYTES = 44;
const DATA_SCAN_WINDOW = 65536;

function wavView(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function indexOfAscii(bytes, text, from, to) {
  const start = Math.max(0, from);
  const end = Math.min(bytes.byteLength - text.length, to);
  for (let offset = start; offset <= end; offset += 1) {
    let matched = true;
    for (let index = 0; index < text.length; index += 1) {
      if (bytes[offset + index] !== text.charCodeAt(index)) {
        matched = false;
        break;
      }
    }
    if (matched) return offset;
  }
  return -1;
}

function readFmt(view, start) {
  return {
    format: view.getUint16(start, true),
    channels: view.getUint16(start + 2, true),
    sampleRate: view.getUint32(start + 4, true),
    blockAlign: view.getUint16(start + 12, true),
    bits: view.getUint16(start + 14, true),
  };
}

export function pcmWavHeaderFits(prefix, fileSize) {
  const bytes = prefix instanceof Uint8Array ? prefix : null;
  const total = Number(fileSize);
  if (!bytes || bytes.byteLength < PCM_WAV_HEADER_BYTES || !Number.isFinite(total) || total < PCM_WAV_HEADER_BYTES) {
    return false;
  }
  if (readAscii(bytes, 0, 4) !== "RIFF" || readAscii(bytes, 8, 4) !== "WAVE") return false;
  if (readAscii(bytes, 12, 4) !== "fmt " || readAscii(bytes, 36, 4) !== "data") return false;
  const view = wavView(bytes);
  if (view.getUint32(16, true) !== 16 || view.getUint16(20, true) !== 1) return false;
  const blockAlign = view.getUint16(32, true);
  const dataSize = view.getUint32(40, true);
  if (blockAlign < 1 || dataSize % blockAlign !== 0) return false;
  return view.getUint32(4, true) === total - 8 && dataSize === total - PCM_WAV_HEADER_BYTES;
}

export function wavDataChunkOverruns(prefix, fileSize) {
  const bytes = prefix instanceof Uint8Array ? prefix : null;
  const total = Number(fileSize);
  if (!bytes || bytes.byteLength < PCM_WAV_HEADER_BYTES || !Number.isFinite(total) || total < PCM_WAV_HEADER_BYTES) {
    return false;
  }
  if (readAscii(bytes, 0, 4) !== "RIFF" || readAscii(bytes, 8, 4) !== "WAVE") return false;
  if (pcmWavHeaderFits(bytes, total)) return false;
  return true;
}

export function repairWavChunkSizes(bytes) {
  const playable = canonicalPcmWav(bytes);
  if (playable === bytes) return false;
  bytes.set(playable.subarray(0, Math.min(bytes.byteLength, playable.byteLength)));
  return true;
}

function locatePcmPayload(bytes) {
  const view = wavView(bytes);
  let fmt = null;
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const id = readAscii(bytes, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const remaining = bytes.byteLength - start;
    if (id === "fmt " && remaining >= 16 && size >= 16) {
      fmt = readFmt(view, start);
    }
    if (id === "data") {
      return { fmt, start, size, remaining };
    }
    const next = start + size + (size % 2);
    if (size > remaining || next <= offset || next > bytes.byteLength) {
      const found = indexOfAscii(bytes, "data", offset + 4, offset + DATA_SCAN_WINDOW);
      if (found < 0) return { fmt, start: -1, size: 0, remaining: 0 };
      offset = found;
      continue;
    }
    offset = next;
  }
  return { fmt, start: -1, size: 0, remaining: 0 };
}

function writeCanonicalPcmWav(fmt, pcm) {
  const blockAlign = fmt.blockAlign;
  const out = new Uint8Array(PCM_WAV_HEADER_BYTES + pcm.byteLength);
  const view = new DataView(out.buffer);
  const write = (offset, text) => {
    for (let index = 0; index < text.length; index += 1) {
      out[offset + index] = text.charCodeAt(index);
    }
  };
  write(0, "RIFF");
  view.setUint32(4, 36 + pcm.byteLength, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, fmt.channels, true);
  view.setUint32(24, fmt.sampleRate, true);
  view.setUint32(28, fmt.sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, fmt.bits, true);
  write(36, "data");
  view.setUint32(40, pcm.byteLength, true);
  out.set(pcm, PCM_WAV_HEADER_BYTES);
  return out;
}

// Rebuild a Fish WAV as a 44-byte PCM header plus the samples we actually
// received. An already-honest header is returned as the same array.
export function canonicalPcmWav(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < PCM_WAV_HEADER_BYTES) return bytes;
  if (readAscii(bytes, 0, 4) !== "RIFF" || readAscii(bytes, 8, 4) !== "WAVE") return bytes;
  if (pcmWavHeaderFits(bytes, bytes.byteLength)) return bytes;

  const located = locatePcmPayload(bytes);
  const fmt = located.fmt;
  if (!fmt || located.start < 0 || fmt.format !== 1 || fmt.channels < 1 || fmt.sampleRate < 1 || fmt.bits < 8) {
    return bytes;
  }
  const blockAlign = fmt.blockAlign > 0
    ? fmt.blockAlign
    : Math.ceil((fmt.channels * fmt.bits) / 8);
  if (blockAlign < 1) return bytes;
  let pcmLength = located.size === 0 || located.size > located.remaining
    ? located.remaining
    : located.size;
  if (!Number.isFinite(pcmLength) || pcmLength < blockAlign) return bytes;
  pcmLength -= pcmLength % blockAlign;
  const pcm = bytes.subarray(located.start, located.start + pcmLength);
  return writeCanonicalPcmWav({ ...fmt, blockAlign }, pcm);
}
