// Incremental speech-safe segmenter for a live-call token stream.
// Emits on sentence boundaries, not on tokens. Abbreviations, initials,
// decimals, and a trailing fragment stay buffered until they are unambiguous
// or the stream is flushed.

const HARD_LIMIT = 320;
const SOFT_LIMIT = 180;
const MIN_PIECE = 40;

const ABBREVIATIONS = new Set([
  "mr", "mrs", "ms", "miss", "dr", "prof", "sr", "jr", "st", "ave", "rd",
  "blvd", "vs", "etc", "inc", "ltd", "co", "fig", "vol", "gen", "col", "sgt",
  "capt", "lt", "approx", "dept", "al", "eg", "ie", "am", "pm", "us", "uk",
  "phd", "md", "ba", "ma", "misc",
]);

function hasSpeech(text) {
  return /[A-Za-z0-9]/.test(text);
}

function abbreviationKey(buffer, periodIndex) {
  let start = periodIndex;
  while (start > 0 && /[A-Za-z.]/.test(buffer[start - 1])) {
    start -= 1;
  }
  const raw = buffer.slice(start, periodIndex);
  if (!raw) {
    return "";
  }
  if (/^[A-Za-z]$/.test(raw)) {
    return "initial";
  }
  return raw.replace(/\./g, "").toLowerCase();
}

function isClosing(char) {
  return char === "\"" || char === "'" || char === ")" || char === "]"
    || char === "”" || char === "’";
}

// Returns the cut index after the boundary's trailing whitespace, or -1.
function findSentenceCut(buffer) {
  for (let index = 0; index < buffer.length; index += 1) {
    const char = buffer[index];
    const isEllipsisChar = char === "…" ;
    if (char !== "." && char !== "!" && char !== "?" && !isEllipsisChar) {
      continue;
    }

    let end = index + 1;
    while (end < buffer.length && (buffer[end] === "." || buffer[end] === "!" || buffer[end] === "?" || buffer[end] === "…")) {
      end += 1;
    }
    while (end < buffer.length && isClosing(buffer[end])) {
      end += 1;
    }
    if (end >= buffer.length) {
      return -1;
    }
    if (!/\s/.test(buffer[end])) {
      continue;
    }

    const punct = buffer.slice(index, end);
    const dottedPause = (punct.match(/\./g) || []).length >= 3 || punct.includes("…");
    if (!/[!?]/.test(punct) && !dottedPause) {
      const key = abbreviationKey(buffer, index);
      if (key === "initial" || ABBREVIATIONS.has(key)) {
        continue;
      }
      const next = buffer.slice(end).match(/\s+(\S)/);
      if (next && /[a-z]/.test(next[1])) {
        continue;
      }
    }

    let cut = end;
    while (cut < buffer.length && /\s/.test(buffer[cut])) {
      cut += 1;
    }
    return cut;
  }
  return -1;
}

function findSoftCut(buffer) {
  if (buffer.length < HARD_LIMIT) {
    return -1;
  }
  const window = buffer.slice(0, HARD_LIMIT);
  let whitespace = -1;
  let clause = -1;
  for (let index = MIN_PIECE; index < window.length - 1; index += 1) {
    const char = window[index];
    if ((char === "," || char === ";" || char === ":" || char === "—" || char === "–") && /\s/.test(window[index + 1])) {
      let cut = index + 1;
      while (cut < window.length && /\s/.test(window[cut])) {
        cut += 1;
      }
      if (window.length >= SOFT_LIMIT || buffer.length >= HARD_LIMIT) {
        clause = cut;
      }
    } else if (/\s/.test(char)) {
      whitespace = index + 1;
    }
  }
  if (clause >= MIN_PIECE) {
    return clause;
  }
  if (whitespace >= MIN_PIECE) {
    return whitespace;
  }
  return HARD_LIMIT;
}

function takeReady(buffer) {
  const pieces = [];
  let rest = buffer;
  while (rest) {
    const sentenceCut = findSentenceCut(rest);
    if (sentenceCut > 0) {
      const text = rest.slice(0, sentenceCut).trim();
      rest = rest.slice(sentenceCut);
      if (hasSpeech(text)) {
        pieces.push(text);
      }
      continue;
    }
    const softCut = findSoftCut(rest);
    if (softCut > 0) {
      const text = rest.slice(0, softCut).trim();
      rest = rest.slice(softCut);
      if (hasSpeech(text)) {
        pieces.push(text);
      }
      continue;
    }
    break;
  }
  return { pieces, rest };
}

export function createSpeechSegmenter() {
  let buffer = "";

  function push(delta) {
    buffer += String(delta || "");
    const ready = takeReady(buffer);
    buffer = ready.rest;
    return ready.pieces;
  }

  function flush() {
    const text = buffer.trim();
    buffer = "";
    return hasSpeech(text) ? [text] : [];
  }

  function pending() {
    return buffer;
  }

  return { push, flush, pending };
}

export const SPEECH_SEGMENT_LIMITS = Object.freeze({
  hard: HARD_LIMIT,
  soft: SOFT_LIMIT,
  minPiece: MIN_PIECE,
});
