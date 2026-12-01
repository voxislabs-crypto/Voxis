/**
 * Mocked Sopro worker.
 *
 * These tests spawn a stand-in Python process that speaks the JSON line
 * protocol. They do not load Sopro, torch, or a persona voice.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const PERSONA = 990126;
const BACKEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REFERENCE_DIR = path.join(BACKEND_ROOT, "voice-clones", `persona-${PERSONA}`);

const MOCK_WORKER = String.raw`
import json
import os
import sys
import time

pid_path = os.environ.get("SOPRO_TEST_PID_FILE", "")
status_path = os.environ.get("SOPRO_TEST_STATUS_FILE", "")

def status(message):
    if not status_path:
        return
    with open(status_path, "a", encoding="utf-8") as handle:
        handle.write(message + "\n")
        handle.flush()

if pid_path:
    with open(pid_path, "w", encoding="utf-8") as handle:
        handle.write(str(os.getpid()))
        handle.flush()

mode = os.environ.get("SOPRO_TEST_MODE", "ok")
if mode == "fail-load":
    status("fail-load")
    sys.stdout.write(json.dumps({"ready": False, "error": "weights missing"}) + "\n")
    sys.stdout.flush()
    sys.exit(1)

sys.stdout.write("library log before ready\n")
sys.stdout.flush()
sys.stdout.write(json.dumps({"ready": True, "device": "cpu", "sample_rate": 24000, "load_ms": 4}) + "\n")
sys.stdout.flush()
status("ready")

for line in sys.stdin:
    raw = line.strip()
    if not raw:
        continue
    job = json.loads(raw)
    text = str(job.get("text") or "")
    output = str(job.get("output") or "")
    job_mode = str(job.get("mode") or "")
    reference = str(job.get("reference") or "")
    status("job " + job_mode + " " + text)
    status("ref " + reference)
    if job_mode == "offline" and os.environ.get("SOPRO_TEST_SLOW_OFFLINE") == "1":
        time.sleep(30)
        continue
    if text == "FAIL":
        sys.stdout.write(json.dumps({"ok": False, "error": "synthesis failed"}) + "\n")
        sys.stdout.flush()
        continue
    if output:
        with open(output, "wb") as handle:
            handle.write(b"RIFF" + b"\x00" * 40)
    sys.stdout.write(json.dumps({"ok": True, "mode": job_mode or "offline", "elapsed_ms": 2}) + "\n")
    sys.stdout.flush()
`;

const ENV_KEYS = [
  "SOPRO_PYTHON",
  "SOPRO_WORKER",
  "SOPRO_TMP",
  "SOPRO_CHAT",
  "SOPRO_LONG_CHARS",
  "SOPRO_LATENCY_BUDGET_MS",
  "SOPRO_ASSUMED_RTF",
  "SOPRO_JOB_TIMEOUT_MS",
  "SOPRO_LOAD_TIMEOUT_MS",
  "SOPRO_TEST_PID_FILE",
  "SOPRO_TEST_STATUS_FILE",
  "SOPRO_TEST_MODE",
  "SOPRO_TEST_SLOW_OFFLINE",
];

const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

let pythonBin = "";
let workDir = "";
let workerScript = "";
let pidFile = "";
let statusFile = "";
const trackedPids = [];

function findPython() {
  const candidates = ["python", "python3", "py"];
  for (const candidate of candidates) {
    const result = spawnSync(candidate, ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" });
    if (result.status !== 0) continue;
    const executable = String(result.stdout || "").trim().split(/\r?\n/).filter(Boolean).pop();
    if (executable && fs.existsSync(executable)) return executable;
  }
  throw new Error("Python is required to spawn the mocked Sopro worker.");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readPid() {
  try {
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    if (Number.isInteger(pid) && pid > 0) {
      trackedPids.push(pid);
      return pid;
    }
  } catch {
    // The worker has not written its pid yet.
  }
  return 0;
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killPid(pid) {
  if (!pid) return;
  try {
    process.kill(pid);
  } catch {
    // Already gone.
  }
}

async function waitUntilDead(pid) {
  const started = Date.now();
  while (Date.now() - started < 4000) {
    if (!isAlive(pid)) return;
    await sleep(25);
  }
}

async function loadAdapter() {
  vi.resetModules();
  return import("../services/soproAdapter.js");
}

function speak(adapter, text, personalityId = PERSONA) {
  return adapter.synthesizeSopro({ text, personalityId });
}

beforeAll(() => {
  process.setMaxListeners(40);
  pythonBin = findPython();
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "voxis-sopro-mock-"));
  workerScript = path.join(workDir, "sopro_worker.py");
  fs.writeFileSync(workerScript, MOCK_WORKER);
  fs.mkdirSync(REFERENCE_DIR, { recursive: true });
  fs.writeFileSync(path.join(REFERENCE_DIR, "openvoice-reference.wav"), Buffer.from("not-a-real-clip"));
});

beforeEach(() => {
  pidFile = path.join(workDir, `pid-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`);
  statusFile = path.join(workDir, `status-${Date.now()}-${Math.random().toString(16).slice(2)}.txt`);
  fs.writeFileSync(pidFile, "");
  fs.writeFileSync(statusFile, "");
  process.env.SOPRO_PYTHON = pythonBin;
  process.env.SOPRO_WORKER = workerScript;
  process.env.SOPRO_TMP = workDir;
  process.env.SOPRO_LOAD_TIMEOUT_MS = "10000";
  process.env.SOPRO_JOB_TIMEOUT_MS = "10000";
  process.env.SOPRO_LATENCY_BUDGET_MS = "8000";
  process.env.SOPRO_LONG_CHARS = "280";
  process.env.SOPRO_ASSUMED_RTF = "1";
  process.env.SOPRO_TEST_PID_FILE = pidFile;
  process.env.SOPRO_TEST_STATUS_FILE = statusFile;
  process.env.SOPRO_TEST_MODE = "ok";
  delete process.env.SOPRO_TEST_SLOW_OFFLINE;
  delete process.env.SOPRO_CHAT;
});

afterEach(async () => {
  const current = readPid();
  for (const pid of new Set([...trackedPids, current].filter(Boolean))) {
    killPid(pid);
  }
  trackedPids.length = 0;
  if (current) {
    await waitUntilDead(current);
  }
});

afterAll(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.rmSync(REFERENCE_DIR, { recursive: true, force: true });
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("Sopro chat adapter (mocked process, not the model)", () => {
  it("leaves the chat flag off unless it is true, 1, or on", async () => {
    const adapter = await loadAdapter();
    expect(adapter.soproChatEnabled()).toBe(false);
    process.env.SOPRO_CHAT = "true";
    expect(adapter.soproChatEnabled()).toBe(true);
    process.env.SOPRO_CHAT = "on";
    expect(adapter.soproChatEnabled()).toBe(true);
    process.env.SOPRO_CHAT = "0";
    expect(adapter.soproChatEnabled()).toBe(false);
  });

  it("keeps a short line offline and uses stream for a long line or a tight budget", async () => {
    const adapter = await loadAdapter();
    const offlineEnv = { SOPRO_LONG_CHARS: "280", SOPRO_LATENCY_BUDGET_MS: "8000", SOPRO_ASSUMED_RTF: "1" };
    expect(adapter.selectSoproMode("hello", offlineEnv)).toBe("offline");
    expect(adapter.selectSoproMode("hi", { ...offlineEnv, SOPRO_LATENCY_BUDGET_MS: "200" })).toBe("offline");
    expect(adapter.selectSoproMode("a".repeat(280), offlineEnv)).toBe("stream");
    expect(adapter.selectSoproMode("hello", { ...offlineEnv, SOPRO_LATENCY_BUDGET_MS: "100" })).toBe("stream");
  });

  it("expands apostrophes before the worker and leaves the Piper line untouched", async () => {
    const adapter = await loadAdapter();
    const line = "I\u2019m sure you don\u2019t know Kai\u2019s name.";
    const result = await speak(adapter, line);
    const status = fs.readFileSync(statusFile, "utf8");

    expect(result.synthesisText).toBe("I am sure you do not know Kai's name.");
    expect(status).toContain("job offline I am sure you do not know Kai's name.");
    expect(status).not.toContain("don\u2019t");
    expect(status).not.toContain("don't");

    const piper = vi.fn(async () => ({
      buffer: Buffer.from("RIFF-piper"),
      contentType: "audio/wav",
      engine: "piper",
    }));
    const audio = await adapter.synthesizeSoproOrPiper({
      text: line,
      personalityId: 990127,
      voiceProfile: { engine: "piper" },
      synthesizePiper: piper,
    });

    expect(piper).toHaveBeenCalledWith(line, { engine: "piper" });
    expect(audio.engine).toBe("piper");
    expect(audio.synthesisText).toBeUndefined();
  }, 15000);

  it("hands each sentence wav to the player before the next sentence is spoken", async () => {
    const adapter = await loadAdapter();
    const snapshots = [];
    const results = await adapter.synthesizeSoproSentences({
      text: "I\u2019m here. Don't wait.",
      personalityId: PERSONA,
      onSentenceReady: (sentence) => {
        snapshots.push({
          text: sentence.text,
          status: fs.readFileSync(statusFile, "utf8"),
        });
      },
    });

    expect(results).toHaveLength(2);
    expect(results[0].synthesisText).toBe("I am here.");
    expect(results[1].synthesisText).toBe("Do not wait.");
    expect(results[0].pauseMs).toBeGreaterThan(0);
    expect(results[1].pauseMs).toBe(0);
    expect(snapshots[0].status).toContain("job offline I am here.");
    expect(snapshots[0].status).not.toContain("Do not wait");
    expect(snapshots[1].status).toContain("Do not wait.");
  }, 15000);

  it("sends the stored reference path and returns one wav from the offline path", async () => {
    const adapter = await loadAdapter();
    const result = await speak(adapter, "hello");
    const status = fs.readFileSync(statusFile, "utf8");

    expect(result.engine).toBe("sopro");
    expect(result.contentType).toBe("audio/wav");
    expect(result.soproMode).toBe("offline");
    expect(result.buffer.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(status).toContain("job offline hello");
    expect(status).toContain(path.join(REFERENCE_DIR, "openvoice-reference.wav"));
    expect(isAlive(readPid())).toBe(true);
  }, 15000);

  it("retries a slow offline line once on the streaming path", async () => {
    process.env.SOPRO_TEST_SLOW_OFFLINE = "1";
    process.env.SOPRO_LATENCY_BUDGET_MS = "400";
    const adapter = await loadAdapter();
    const result = await speak(adapter, "hello");
    const status = fs.readFileSync(statusFile, "utf8");

    expect(result.soproMode).toBe("stream");
    expect(status).toContain("job offline hello");
    expect(status).toContain("job stream hello");
    expect(status.match(/ready/g).length).toBeGreaterThan(1);
  }, 15000);

  it("falls back to Piper when the worker fails and stops there", async () => {
    const adapter = await loadAdapter();
    const piper = vi.fn(async () => ({
      buffer: Buffer.from("RIFF-piper"),
      contentType: "audio/wav",
      engine: "piper",
    }));
    const audio = await adapter.synthesizeSoproOrPiper({
      text: "FAIL",
      personalityId: PERSONA,
      voiceProfile: { engine: "piper" },
      synthesizePiper: piper,
    });

    expect(piper).toHaveBeenCalledTimes(1);
    expect(audio.engine).toBe("piper");
    expect(audio.soproFallback).toBe(true);
    expect(audio.soproFallbackReason).toMatch(/synthesis failed/);
    expect(audio.buffer.toString("utf8")).toContain("RIFF-piper");
  }, 15000);

  it("rethrows when Piper also fails and does not try another engine", async () => {
    const adapter = await loadAdapter();
    const piper = vi.fn(async () => {
      throw new Error("piper missing");
    });
    await expect(adapter.synthesizeSoproOrPiper({
      text: "FAIL",
      personalityId: PERSONA,
      voiceProfile: { engine: "piper" },
      synthesizePiper: piper,
    })).rejects.toThrow(/piper missing/);
    expect(piper).toHaveBeenCalledTimes(1);
  }, 15000);

  it("uses Piper when the reference clip is missing", async () => {
    const adapter = await loadAdapter();
    const piper = vi.fn(async () => ({
      buffer: Buffer.from("RIFF-piper"),
      contentType: "audio/wav",
      engine: "piper",
    }));
    const audio = await adapter.synthesizeSoproOrPiper({
      text: "hello",
      personalityId: 990127,
      voiceProfile: { engine: "piper" },
      synthesizePiper: piper,
    });

    expect(piper).toHaveBeenCalledTimes(1);
    expect(audio.soproFallback).toBe(true);
    expect(audio.soproFallbackReason).toMatch(/990127/);
    expect(fs.existsSync(pidFile) ? fs.readFileSync(pidFile, "utf8").trim() : "").toBe("");
  }, 15000);
});
