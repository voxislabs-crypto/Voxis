/**
 * Chat-only Sopro adapter.
 *
 * One Python process from the X: environment loads Sopro on first use.
 * Live call never calls this module. A missing model or a failed line throws
 * so the chat TTS path can fall back to Piper.
 */

import { existsSync, promises as fs, openSync, readSync, closeSync, mkdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getVoiceCloneDir } from "./voiceCloneService.js";
import { splitIntoChunks } from "./chunkSpeech.js";

const ADAPTER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PYTHON = "X:\\tts-eval\\sopro\\.venv\\Scripts\\python.exe";
const DEFAULT_HF = "X:\\tts-eval\\hf";
const DEFAULT_TMP = "X:\\tts-eval\\tmp";

let activeWorker = null;
let jobChain = Promise.resolve();
const notedReference = new Set();

export function soproChatEnabled() {
  const flag = String(process.env.SOPRO_CHAT ?? "").trim().toLowerCase();
  return flag === "true" || flag === "1" || flag === "on";
}

export function soproReferencePath(personalityId) {
  return path.join(getVoiceCloneDir(personalityId), "openvoice-reference.wav");
}

function positiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function selectSoproMode(text, env = process.env) {
  const chars = String(text || "").trim().length;
  const longChars = positiveNumber(env.SOPRO_LONG_CHARS, 280);
  const budgetMs = positiveNumber(env.SOPRO_LATENCY_BUDGET_MS, 8000);
  const rtf = positiveNumber(env.SOPRO_ASSUMED_RTF, 1);
  const estimatedWallMs = (chars / 14) * rtf * 1000;
  if (chars >= longChars || estimatedWallMs > budgetMs) {
    return "stream";
  }
  return "offline";
}

function latencyBudgetMs() {
  return positiveNumber(process.env.SOPRO_LATENCY_BUDGET_MS, 8000);
}

function jobTimeoutMs() {
  return positiveNumber(process.env.SOPRO_JOB_TIMEOUT_MS, 120000);
}

function loadTimeoutMs() {
  return positiveNumber(process.env.SOPRO_LOAD_TIMEOUT_MS, 240000);
}

function pythonBin() {
  return String(process.env.SOPRO_PYTHON || "").trim() || DEFAULT_PYTHON;
}

function workerScript() {
  return String(process.env.SOPRO_WORKER || "").trim()
    || path.join(ADAPTER_DIR, "sopro_worker.py");
}

function outputDir() {
  const dir = String(process.env.SOPRO_TMP || "").trim() || DEFAULT_TMP;
  mkdirSync(dir, { recursive: true });
  return dir;
}

function wavSeconds(filePath) {
  let handle = null;
  try {
    handle = openSync(filePath, "r");
    const header = Buffer.alloc(44);
    if (readSync(handle, header, 0, 44, 0) < 44) {
      return null;
    }
    if (header.toString("ascii", 0, 4) !== "RIFF" || header.toString("ascii", 8, 12) !== "WAVE") {
      return null;
    }
    const channels = header.readUInt16LE(22);
    const rate = header.readUInt32LE(24);
    const bits = header.readUInt16LE(34);
    const dataBytes = header.readUInt32LE(40);
    if (!channels || !rate || !bits) {
      return null;
    }
    return dataBytes / (rate * channels * (bits / 8));
  } catch {
    return null;
  } finally {
    if (handle != null) {
      closeSync(handle);
    }
  }
}

function noteReferenceLength(personalityId, filePath) {
  const key = String(personalityId);
  if (notedReference.has(key)) {
    return;
  }
  notedReference.add(key);
  const seconds = wavSeconds(filePath);
  if (seconds == null) {
    return;
  }
  if (seconds < 5 || seconds > 20) {
    console.warn(
      `[TTS] Sopro reference for persona ${key} is ${seconds.toFixed(1)}s. Sopro expects about 5–20s. The stored clip is left unchanged.`,
    );
  }
}

function parseWorkerMessage(line) {
  try {
    const message = JSON.parse(line);
    if (message && typeof message === "object") {
      return message;
    }
  } catch {
    // Torch logs stay off stdout. Ignore anything that is not a protocol line.
  }
  return null;
}

function discardWorker(worker, reason) {
  if (!worker || worker.discarded) {
    return;
  }
  worker.discarded = true;
  if (activeWorker === worker) {
    activeWorker = null;
  }
  try {
    worker.proc.kill();
  } catch {
    // The process may already be gone.
  }
  const error = new Error(reason);
  error.statusCode = 503;
  for (const waiter of worker.waiters.splice(0)) {
    waiter.reject(error);
  }
}

function startWorker() {
  const script = workerScript();
  const python = pythonBin();
  if (!existsSync(python)) {
    const error = new Error(`Sopro Python was not found at ${python}.`);
    error.statusCode = 503;
    throw error;
  }
  if (!existsSync(script)) {
    const error = new Error(`Sopro worker script was not found at ${script}.`);
    error.statusCode = 503;
    throw error;
  }

  const hfHome = String(process.env.SOPRO_HF_HOME || process.env.HF_HOME || DEFAULT_HF).trim() || DEFAULT_HF;
  const temp = outputDir();
  const proc = spawn(python, ["-u", script], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      PYTHONUNBUFFERED: "1",
      PYTHONNOUSERSITE: "1",
      OMP_NUM_THREADS: String(process.env.SOPRO_THREADS || "4"),
      HF_HOME: hfHome,
      HF_HUB_CACHE: String(process.env.SOPRO_HF_HUB_CACHE || hfHome),
      HF_HUB_DISABLE_SYMLINKS_WARNING: "1",
      TEMP: temp,
      TMP: temp,
    },
  });
  const worker = {
    proc,
    discarded: false,
    waiters: [],
    stdoutBuffer: "",
    stderrBuffer: "",
  };

  proc.stdout.on("data", (chunk) => {
    worker.stdoutBuffer += chunk.toString("utf8");
    let newline = worker.stdoutBuffer.indexOf("\n");
    while (newline >= 0) {
      const line = worker.stdoutBuffer.slice(0, newline).trim();
      worker.stdoutBuffer = worker.stdoutBuffer.slice(newline + 1);
      newline = worker.stdoutBuffer.indexOf("\n");
      const message = line ? parseWorkerMessage(line) : null;
      if (!message) {
        continue;
      }
      const waiter = worker.waiters.shift();
      if (waiter) {
        waiter.resolve(message);
      }
    }
  });

  proc.stderr.on("data", (chunk) => {
    worker.stderrBuffer = `${worker.stderrBuffer}${chunk.toString("utf8")}`.slice(-4000);
  });

  proc.stdin.on("error", () => {
    // discardWorker rejects the waiter. This only stops an unhandled EPIPE.
  });

  proc.on("error", (error) => {
    discardWorker(worker, `Sopro worker failed to start: ${error.message}`);
  });

  proc.on("close", (code) => {
    if (worker.discarded) {
      return;
    }
    const detail = String(worker.stderrBuffer || "").trim().slice(-400);
    discardWorker(
      worker,
      `Sopro worker exited with code ${code}${detail ? `: ${detail}` : "."}`,
    );
  });

  worker.readMessage = (timeoutMs, budget = false) => new Promise((resolve, reject) => {
    const entry = {
      resolve: (message) => {
        clearTimeout(timer);
        resolve(message);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    };
    const timer = setTimeout(() => {
      const index = worker.waiters.indexOf(entry);
      if (index >= 0) {
        worker.waiters.splice(index, 1);
      }
      const error = new Error(
        budget
          ? `Sopro offline exceeded ${timeoutMs}ms.`
          : `Sopro synthesis timed out after ${timeoutMs}ms.`,
      );
      error.statusCode = 503;
      error.soproBudgetExceeded = budget;
      discardWorker(worker, error.message);
      reject(error);
    }, timeoutMs);
    worker.waiters.push(entry);
  });

  return worker;
}

async function ensureWorker() {
  if (activeWorker && !activeWorker.discarded && activeWorker.proc.exitCode == null) {
    return activeWorker;
  }
  const worker = startWorker();
  activeWorker = worker;
  const ready = await worker.readMessage(loadTimeoutMs(), false);
  if (!ready?.ready) {
    const message = ready?.error || "Sopro worker failed to load its model.";
    discardWorker(worker, message);
    const error = new Error(message);
    error.statusCode = 503;
    throw error;
  }
  console.info(
    `[TTS] Sopro worker ready on cpu after ${Number(ready.load_ms || 0)}ms. Later chat lines reuse the loaded model.`,
  );
  return worker;
}

function enqueue(task) {
  const run = jobChain.then(task, task);
  jobChain = run.then(() => undefined, () => undefined);
  return run;
}

process.on("exit", () => {
  try {
    activeWorker?.proc.kill();
  } catch {
    // The worker also exits when the backend process does.
  }
});

async function runJob({ text, personalityId, refPath, mode }) {
  const tmpOut = path.join(outputDir(), `voxis-sopro-${randomUUID()}.wav`);
  const worker = await ensureWorker();
  const timeoutMs = mode === "offline" ? latencyBudgetMs() : jobTimeoutMs();
  try {
    worker.proc.stdin.write(`${JSON.stringify({
      text,
      reference: refPath,
      output: tmpOut,
      mode,
      lang: String(process.env.SOPRO_LANG || "en").trim() || "en",
    })}\n`);
  } catch (error) {
    discardWorker(worker, error.message);
    throw error;
  }

  try {
    const result = await worker.readMessage(timeoutMs, mode === "offline");
    if (!result?.ok) {
      const error = new Error(result?.error || "Sopro synthesis failed.");
      error.statusCode = 502;
      throw error;
    }
    const buffer = await fs.readFile(tmpOut);
    if (!buffer.length) {
      const error = new Error("Sopro wrote an empty WAV.");
      error.statusCode = 502;
      throw error;
    }
    console.info(
      `[TTS] Sopro ${result.mode || mode} for persona ${personalityId} finished in ${Number(result.elapsed_ms || 0)}ms.`,
    );
    return {
      buffer,
      contentType: "audio/wav",
      engine: "sopro",
      soproMode: result.mode || mode,
      synthesisText: text,
    };
  } finally {
    await fs.unlink(tmpOut).catch(() => {});
  }
}

// Sopro reads an apostrophe as a break, or tries to pronounce it.
// Curly marks are folded to ', then common contractions are expanded.
// Possessives (Kai's, James's) and names (O'Brien) keep their apostrophe.
// Piper fallback still receives the original line from synthesizeSoproOrPiper.
const CURLY_APOSTROPHE = /[\u2018\u2019\u201A\u201B\u02BC\u2032\u00B4\uFF07]/g;
const HAD_NEXT = new Set(["been", "gone", "done", "seen", "gotten", "got", "better"]);
const HAS_NEXT = new Set(["been", "got", "gotten"]);
const IRREGULARS = [
  ["o'clock", "oclock"],
  ["'cause", "because"],
  ["shan't", "shall not"],
  ["'twas", "it was"],
  ["'till", "until"],
  ["won't", "will not"],
  ["can't", "cannot"],
  ["yes'm", "yes maam"],
  ["ain't", "aint"],
  ["let's", "let us"],
  ["y'all", "you all"],
  ["c'mon", "come on"],
  ["ma'am", "maam"],
  ["'tis", "it is"],
  ["'cos", "because"],
  ["'til", "until"],
  ["i'm", "i am"],
  ["'em", "them"],
];

function applySpokenCase(source, expansion) {
  const letters = String(source || "").replace(/[^A-Za-z]/g, "");
  if (letters && letters === letters.toUpperCase()) {
    return expansion.toUpperCase();
  }
  const first = letters.charAt(0);
  if (first && first === first.toUpperCase()) {
    return expansion.charAt(0).toUpperCase() + expansion.slice(1);
  }
  return expansion;
}

function nextWord(text, index) {
  const match = /^\s+([A-Za-z]+)/.exec(String(text || "").slice(index));
  return match ? match[1].toLowerCase() : "";
}

function replaceIrregulars(text) {
  const entries = [...IRREGULARS].sort((left, right) => right[0].length - left[0].length);
  const spoken = new Map(entries.map(([from, to]) => [from, to]));
  const pattern = new RegExp(
    `(?<![A-Za-z0-9])(?:${entries.map(([from]) => from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![A-Za-z0-9])`,
    "gi",
  );
  return text.replace(pattern, (match) => {
    const expansion = spoken.get(match.toLowerCase());
    return expansion ? applySpokenCase(match, expansion) : match;
  });
}

function expandSuffix(text, suffix, chooseWord) {
  const pattern = new RegExp(`(?<![A-Za-z0-9])([A-Za-z]+)${suffix}(?![A-Za-z0-9])`, "gi");
  return text.replace(pattern, (match, stem, offset) => {
    const word = chooseWord(stem.toLowerCase(), nextWord(text, offset + match.length));
    return applySpokenCase(match, `${stem.toLowerCase()} ${word}`);
  });
}

const COPULA_STEMS = new Set([
  "he", "she", "it", "that", "there", "here", "what", "who", "where", "how", "when", "why",
]);

function expandCopula(text) {
  return text.replace(
    /(?<![A-Za-z0-9])([A-Za-z]+)'s(?![A-Za-z0-9])/gi,
    (match, stem, offset) => {
      if (!COPULA_STEMS.has(stem.toLowerCase())) return match;
      const word = HAS_NEXT.has(nextWord(text, offset + match.length)) ? "has" : "is";
      return applySpokenCase(match, `${stem.toLowerCase()} ${word}`);
    },
  );
}

export function prepareSoproSpeech(text) {
  const source = String(text || "").replace(CURLY_APOSTROPHE, "'");
  const irregular = replaceIrregulars(source);
  const withHave = expandSuffix(irregular, "'ve", () => "have");
  const withNot = expandSuffix(withHave, "n't", () => "not");
  const withWill = expandSuffix(withNot, "'ll", () => "will");
  const withAre = expandSuffix(withWill, "'re", () => "are");
  const withWould = expandSuffix(withAre, "'d", (_stem, follower) => (
    HAD_NEXT.has(follower) ? "had" : "would"
  ));
  return expandCopula(withWould);
}

export async function synthesizeSopro({ text, personalityId }) {
  const refPath = soproReferencePath(personalityId);
  try {
    await fs.access(refPath);
  } catch {
    const error = new Error(
      `No reference clip at ${refPath}. Sopro uses the existing OpenVoice WAV.`,
    );
    error.statusCode = 400;
    throw error;
  }
  noteReferenceLength(personalityId, refPath);
  const spoken = prepareSoproSpeech(text);
  const mode = selectSoproMode(spoken);
  try {
    return await enqueue(() => runJob({ text: spoken, personalityId, refPath, mode }));
  } catch (error) {
    if (mode === "offline" && error?.soproBudgetExceeded) {
      console.warn(
        `[TTS] Sopro offline exceeded ${latencyBudgetMs()}ms for persona ${personalityId}. Retrying the streaming path.`,
      );
      return enqueue(() => runJob({ text: spoken, personalityId, refPath, mode: "stream" }));
    }
    throw error;
  }
}

// One reply becomes one WAV per sentence. The single-sentence job above is unchanged.
// pauseMs is the gap after that sentence. The last sentence has no trailing gap.
export async function synthesizeSoproSentences({ text, personalityId, onSentenceReady, synthesize }) {
  const speak = typeof synthesize === "function" ? synthesize : synthesizeSopro;
  const chunks = splitIntoChunks(text);
  const results = [];

  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    const audio = await speak({ text: chunk.text, personalityId });
    const sentence = {
      ...audio,
      text: chunk.text,
      index,
      sentenceCount: chunks.length,
      pauseMs: index === chunks.length - 1 ? 0 : Number(chunk.pauseMs || 0),
    };
    results.push(sentence);
    if (typeof onSentenceReady === "function") {
      await onSentenceReady(sentence);
    }
  }

  return results;
}

export function encodeSoproSentenceEvent(sentence = {}) {
  const buffer = Buffer.isBuffer(sentence.buffer)
    ? sentence.buffer
    : Buffer.from(sentence.buffer || []);
  const telemetry = sentence.telemetry && typeof sentence.telemetry === "object"
    ? sentence.telemetry
    : {};

  return {
    event: "sentence",
    index: Number(sentence.index || 0),
    sentenceCount: Number(sentence.sentenceCount || 0),
    pauseMs: Number(sentence.pauseMs || 0),
    text: String(sentence.text || ""),
    contentType: String(sentence.contentType || "audio/wav"),
    engine: String(sentence.engine || telemetry.chosenEngine || "sopro"),
    sfxTimeline: Array.isArray(sentence.sfx) ? sentence.sfx : [],
    telemetry: {
      requested: telemetry.requested,
      chosenEngine: telemetry.chosenEngine || sentence.engine || "sopro",
      fallbackUsed: Boolean(telemetry.fallbackUsed || sentence.soproFallback),
      fallbackFrom: telemetry.fallbackFrom || (sentence.soproFallback ? "sopro" : undefined),
      fallbackReason: telemetry.fallbackReason || sentence.soproFallbackReason,
    },
    audioBase64: buffer.toString("base64"),
  };
}

export async function synthesizeSoproOrPiper({ text, personalityId, voiceProfile, synthesizePiper }) {
  try {
    return await synthesizeSopro({ text, personalityId });
  } catch (error) {
    const reason = String(error?.message || error || "Sopro failed.");
    console.warn(`[TTS] Sopro failed (${reason}). Falling back to Piper.`);
    try {
      const audio = await synthesizePiper(text, voiceProfile);
      return {
        ...audio,
        engine: audio?.engine || "piper",
        soproFallback: true,
        soproFallbackReason: reason,
      };
    } catch (piperError) {
      piperError.soproFallbackReason = reason;
      throw piperError;
    }
  }
}
