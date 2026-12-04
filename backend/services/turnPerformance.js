import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";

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
      console.info("[turn-performance]", {
        ...this.snapshot(),
        outcome,
        totalDurationMs: Math.round(performance.now() - startedAt),
      });
    },
  };
}
