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

export function createTurnPerformanceTracker({ turnId = null, channel = "unknown", personaId = null, personaName = null } = {}) {
  const startedAt = performance.now();
  const correlationId = turnId
    ? createHash("sha256").update(String(turnId)).digest("hex").slice(0, 16)
    : null;
  const stages = {};
  const providerAttempts = [];
  let contextPreparationMs = null;
  let firstTokenMs = null;
  let reported = false;
  let safePersonaId = Number.isInteger(Number(personaId)) && Number(personaId) > 0 ? Number(personaId) : null;
  let safePersonaName = personaName ? String(personaName).replace(/[^a-zA-Z0-9 ._-]/g, "_").slice(0, 80) : null;
  let requestContext = null;
  let voicePipeline = null;

  function setIdentity({ id = null, name = null } = {}) {
    safePersonaId = Number.isInteger(Number(id)) && Number(id) > 0 ? Number(id) : null;
    safePersonaName = name ? String(name).replace(/[^a-zA-Z0-9 ._-]/g, "_").slice(0, 80) : null;
  }

  function recordRequestContext({
    messages = [], historyCount = null, personaMemoryCount = null, userMemoryCount = null,
    visualMemoryCount = null, sharedMemoryMessageCount = null, rawHistoryChars = null,
    personaPromptChars = null, injectedMemoryCount = null,
  } = {}) {
    const safeMessages = Array.isArray(messages) ? messages : [];
    const roleStats = { system: { count: 0, chars: 0 }, user: { count: 0, chars: 0 }, assistant: { count: 0, chars: 0 }, other: { count: 0, chars: 0 } };
    for (const message of safeMessages) {
      const role = Object.hasOwn(roleStats, message?.role) ? message.role : "other";
      const chars = typeof message?.content === "string" ? message.content.length : 0;
      roleStats[role].count += 1;
      roleStats[role].chars += chars;
    }
    requestContext = {
      messageCount: safeMessages.length,
      totalChars: Object.values(roleStats).reduce((sum, entry) => sum + entry.chars, 0),
      roleStats,
      historyCount: historyCount == null ? null : (Number.isFinite(Number(historyCount)) ? Math.max(0, Number(historyCount)) : null),
      personaMemoryCount: personaMemoryCount == null ? null : (Number.isFinite(Number(personaMemoryCount)) ? Math.max(0, Number(personaMemoryCount)) : null),
      userMemoryCount: userMemoryCount == null ? null : (Number.isFinite(Number(userMemoryCount)) ? Math.max(0, Number(userMemoryCount)) : null),
      visualMemoryCount: visualMemoryCount == null ? null : (Number.isFinite(Number(visualMemoryCount)) ? Math.max(0, Number(visualMemoryCount)) : null),
      sharedMemoryMessageCount: sharedMemoryMessageCount == null ? null : (Number.isFinite(Number(sharedMemoryMessageCount)) ? Math.max(0, Number(sharedMemoryMessageCount)) : null),
      rawHistoryChars: rawHistoryChars == null ? null : (Number.isFinite(Number(rawHistoryChars)) ? Math.max(0, Number(rawHistoryChars)) : null),
      personaPromptChars: personaPromptChars == null ? null : (Number.isFinite(Number(personaPromptChars)) ? Math.max(0, Number(personaPromptChars)) : null),
      injectedMemoryCount: injectedMemoryCount == null ? null : (Number.isFinite(Number(injectedMemoryCount)) ? Math.max(0, Number(injectedMemoryCount)) : null),
    };
  }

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

  function measureSync(stage, operation) {
    const started = performance.now();
    let outcome = "success";
    try {
      return operation();
    } catch (error) {
      outcome = "failure";
      throw error;
    } finally {
      record(stage, performance.now() - started, { outcome });
    }
  }

  return {
    record,
    setIdentity,
    recordRequestContext,
    recordProviderAttempt(attempt) {
      if (!attempt || typeof attempt !== "object") return;
      const safeLabel = (value, max = 100) => String(value || "unknown").replace(/[^a-zA-Z0-9._:/-]/g, "_").slice(0, max);
      providerAttempts.push({
        attempt: Math.max(1, Number(attempt.attempt) || providerAttempts.length + 1),
        provider: safeLabel(attempt.provider, 40),
        model: safeLabel(attempt.model, 120),
        responseModel: attempt.responseModel ? safeLabel(attempt.responseModel, 120) : null,
        inputTokens: attempt.inputTokens == null ? null : (Number.isFinite(Number(attempt.inputTokens)) ? Math.max(0, Math.round(Number(attempt.inputTokens))) : null),
        outputTokens: attempt.outputTokens == null ? null : (Number.isFinite(Number(attempt.outputTokens)) ? Math.max(0, Math.round(Number(attempt.outputTokens))) : null),
        outcome: attempt.outcome === "success" ? "success" : attempt.outcome === "cancelled" ? "cancelled" : "failure",
        fallback: attempt.fallback === true,
        fallbackReason: attempt.fallbackReason ? safeLabel(attempt.fallbackReason, 60) : null,
        providerStatus: attempt.providerStatus == null ? null : (Number.isFinite(Number(attempt.providerStatus)) ? Number(attempt.providerStatus) : null),
        requestPreparationMs: Math.round(Math.max(0, Number(attempt.requestPreparationMs) || 0)),
        requestToHeadersMs: attempt.requestToHeadersMs == null ? null : Math.round(Math.max(0, Number(attempt.requestToHeadersMs) || 0)),
        headersToFirstChunkMs: attempt.headersToFirstChunkMs == null ? null : Math.round(Math.max(0, Number(attempt.headersToFirstChunkMs) || 0)),
        requestToFirstContentMs: attempt.requestToFirstContentMs == null ? null : Math.round(Math.max(0, Number(attempt.requestToFirstContentMs) || 0)),
        streamReadWaitMs: Math.round(Math.max(0, Number(attempt.streamReadWaitMs) || 0)),
        tokenCallbackMs: Math.round(Math.max(0, Number(attempt.tokenCallbackMs) || 0)),
        interTokenGapTotalMs: Math.round(Math.max(0, Number(attempt.interTokenGapTotalMs) || 0)),
        interTokenGapMaxMs: Math.round(Math.max(0, Number(attempt.interTokenGapMaxMs) || 0)),
        totalMs: Math.round(Math.max(0, Number(attempt.totalMs) || 0)),
        errorClass: attempt.errorClass ? safeLabel(attempt.errorClass, 80) : null,
      });
    },
    measure,
    measureSync,
    markContextPrepared() {
      if (contextPreparationMs === null) {
        contextPreparationMs = performance.now() - startedAt;
      }
    },
    markFirstToken() {
      if (firstTokenMs === null) firstTokenMs = performance.now() - startedAt;
    },
    recordVoicePipeline(details = {}) {
      const elapsed = (value) => {
        const numeric = Number(value);
        return Number.isFinite(numeric) ? Math.round(Math.max(0, numeric)) : null;
      };
      const label = (value, max = 80) => {
        const text = String(value || "")
          .replace(/[^a-zA-Z0-9._:/-]/g, "_")
          .replace(/_+/g, "_")
          .replace(/^_|_$/g, "")
          .slice(0, max);
        return text || null;
      };
      const gaps = Array.isArray(details.segmentGapMs)
        ? details.segmentGapMs.map(elapsed).filter((value) => value !== null).slice(0, 8)
        : [];
      voicePipeline = {
        batchSpeech: details.batchSpeech === true,
        ttsEngine: label(details.ttsEngine, 40),
        model: label(details.model, 120),
        segmentCount: elapsed(details.segmentCount) ?? 0,
        cancelReason: label(details.cancelReason, 60),
        llmDispatchOffsetMs: elapsed(details.llmDispatchOffsetMs),
        firstTokenOffsetMs: elapsed(details.firstTokenOffsetMs),
        firstSpeechSegmentOffsetMs: elapsed(details.firstSpeechSegmentOffsetMs),
        firstTtsDispatchOffsetMs: elapsed(details.firstTtsDispatchOffsetMs),
        firstTtsCompleteOffsetMs: elapsed(details.firstTtsCompleteOffsetMs),
        firstAudioDeliveryOffsetMs: elapsed(details.firstAudioDeliveryOffsetMs),
        turnCompleteOffsetMs: elapsed(details.turnCompleteOffsetMs),
        segmentGapMs: gaps,
      };
    },
    snapshot() {
      return {
        event: "turn.performance",
        correlationId,
        channel,
        personaId: safePersonaId,
        personaName: safePersonaName,
        voicePipeline,
        requestContext: requestContext ? JSON.parse(JSON.stringify(requestContext)) : null,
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
        providerAttempts: providerAttempts.map((attempt) => ({ ...attempt })),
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
