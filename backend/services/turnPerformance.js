import { createHash } from "node:crypto";
import { appendFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const DEFAULT_LOG_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../telemetry/turn-performance.jsonl");
const MAX_LOG_BYTES = 5 * 1024 * 1024;
let logWriteQueue = Promise.resolve();

async function appendPerformanceEvent(event) {
  const logPath = process.env.VOXIS_TURN_PERFORMANCE_LOG_PATH || DEFAULT_LOG_PATH;
  const backupPath = `${logPath}.1`;
  await mkdir(dirname(logPath), { recursive: true });

  try {
    const current = await stat(logPath);
    if (current.size >= MAX_LOG_BYTES) {
      await rm(backupPath, { force: true });
      await rename(logPath, backupPath);
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  await appendFile(logPath, `${JSON.stringify({ writtenAt: new Date().toISOString(), ...event })}\n`, "utf8");
}

function queuePerformanceEvent(event) {
  if (process.env.NODE_ENV === "test" && !process.env.VOXIS_TURN_PERFORMANCE_LOG_PATH) return;
  logWriteQueue = logWriteQueue
    .then(() => appendPerformanceEvent(event))
    .catch((error) => {
      // Telemetry must never interrupt a conversational turn.
      console.warn("[turn-performance] persistent log write failed:", error.message);
    });
}

export async function flushTurnPerformanceLogs() {
  await logWriteQueue;
}

export function createTurnPerformanceTracker({ turnId = null, channel = "unknown" } = {}) {
  const startedAt = performance.now();
  const correlationId = turnId
    ? createHash("sha256").update(String(turnId)).digest("hex").slice(0, 16)
    : null;
  const stages = {};
  let contextPreparationMs = null;
  let firstTokenMs = null;
  let reported = false;

  function record(stage, durationMs, { invocationCount = 1, outcome = "success" } = {}) {
    const entry = stages[stage] || {
      durationMs: 0,
      invocationCount: 0,
      failures: 0,
    };
    entry.durationMs += Math.max(0, Number(durationMs) || 0);
    entry.invocationCount += Math.max(0, Number(invocationCount) || 0);
    if (outcome !== "success") entry.failures += 1;
    stages[stage] = entry;
  }

  async function measure(stage, operation) {
    const started = performance.now();
    let outcome = "success";
    try {
      return await operation();
    } catch (error) {
      outcome = "failure";
      throw error;
    } finally {
      record(stage, performance.now() - started, { outcome });
    }
  }

  return {
    record,
    measure,
    markContextPrepared() {
      if (contextPreparationMs === null) {
        contextPreparationMs = performance.now() - startedAt;
      }
    },
    markFirstToken() {
      if (firstTokenMs === null) firstTokenMs = performance.now() - startedAt;
    },
    snapshot() {
      return {
        event: "turn.performance",
        correlationId,
        channel,
        contextPreparationMs: contextPreparationMs === null
          ? null
          : Math.round(contextPreparationMs),
        timeToFirstTokenMs: firstTokenMs === null ? null : Math.round(firstTokenMs),
        stages: Object.fromEntries(Object.entries(stages).map(([name, value]) => [
          name,
          {
            durationMs: Math.round(value.durationMs),
            invocationCount: value.invocationCount,
            failures: value.failures,
          },
        ])),
      };
    },
    report(outcome = "success") {
      if (reported) return;
      reported = true;
      const event = {
        ...this.snapshot(),
        outcome,
        totalDurationMs: Math.round(performance.now() - startedAt),
      };
      console.info("[turn-performance]", event);
      queuePerformanceEvent(event);
    },
  };
}
