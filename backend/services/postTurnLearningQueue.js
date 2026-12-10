import { randomUUID } from "node:crypto";
import db from "../db/db.js";
import { writeExtractedPersonalityMemories } from "./personalityMemoryWrite.js";
import { extractPersonaPreferencesFromConversation } from "./preferencesService.js";
import {
  upsertPersonaPreference,
  prunePersonaPreferences,
} from "../models/preferencesModel.js";

const POLL_INTERVAL_MS = 1_000;
const LEASE_TIMEOUT_MS = 5 * 60_000;
const MAX_ATTEMPTS = 4;
const MAX_BATCH_SIZE = 2;
const ALLOWED_TASKS = new Set(["personality_memory", "persona_preferences"]);

let workerTimer = null;
let workerRunning = false;

function isoNow() {
  return new Date().toISOString();
}

export function enqueuePostTurnLearningJob({ taskType, turnId, payload }) {
  if (!ALLOWED_TASKS.has(taskType)) {
    throw new Error(`Unsupported post-turn learning task: ${taskType}`);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Post-turn learning payload must be an object");
  }

  const stableTurnId = String(turnId || randomUUID()).trim();
  const idempotencyKey = `${stableTurnId}:${taskType}`;
  const now = isoNow();

  const insertResult = db.prepare(`
    INSERT OR IGNORE INTO post_turn_learning_jobs
      (idempotencyKey, taskType, payload, status, attempts, maxAttempts, availableAt, createdAt, updatedAt)
    VALUES (?, ?, ?, 'queued', 0, ?, ?, ?, ?)
  `).run(
    idempotencyKey,
    taskType,
    JSON.stringify(payload),
    MAX_ATTEMPTS,
    now,
    now,
    now,
  );

  const job = db.prepare(
    "SELECT id, status FROM post_turn_learning_jobs WHERE idempotencyKey = ?",
  ).get(idempotencyKey);

  return {
    jobId: Number(job?.id) || null,
    status: job?.status || "unknown",
    duplicate: insertResult.changes === 0,
  };
}

function claimNextJob() {
  const now = isoNow();
  const staleBefore = new Date(Date.now() - LEASE_TIMEOUT_MS).toISOString();

  return db.transaction(() => {
    const job = db.prepare(`
      SELECT *
      FROM post_turn_learning_jobs
      WHERE (status = 'queued' AND availableAt <= ?)
         OR (status = 'running' AND lockedAt <= ?)
      ORDER BY createdAt ASC, id ASC
      LIMIT 1
    `).get(now, staleBefore);

    if (!job) return null;

    if (job.status === "running" && Number(job.attempts || 0) >= Number(job.maxAttempts || MAX_ATTEMPTS)) {
      db.prepare(`
        UPDATE post_turn_learning_jobs
        SET status = 'failed',
            payload = '{}',
            lockedAt = NULL,
            lastError = 'Worker lease expired after maximum attempts',
            updatedAt = ?
        WHERE id = ? AND status = 'running' AND lockedAt <= ?
      `).run(now, job.id, staleBefore);
      return null;
    }

    const claimed = db.prepare(`
      UPDATE post_turn_learning_jobs
      SET status = 'running',
          attempts = attempts + 1,
          lockedAt = ?,
          updatedAt = ?
      WHERE id = ?
        AND (
          status = 'queued'
          OR (status = 'running' AND lockedAt <= ?)
        )
    `).run(now, now, job.id, staleBefore);

    if (!claimed.changes) return null;
    return {
      ...job,
      attempts: Number(job.attempts || 0) + 1,
      lockedAt: now,
    };
  }).immediate();
}

async function executeJob(job) {
  const payload = JSON.parse(job.payload || "{}");

  if (job.taskType === "personality_memory") {
    await writeExtractedPersonalityMemories(payload);
    return;
  }

  if (job.taskType === "persona_preferences") {
    const userId = Number(payload.userId);
    const personalityId = Number(payload.personalityId);
    if (!Number.isInteger(userId) || userId <= 0 || !Number.isInteger(personalityId) || personalityId <= 0) {
      throw new Error("Preference learning job has an invalid user/personality scope");
    }

    const preferences = await extractPersonaPreferencesFromConversation({
      personality: payload.personality,
      userMessage: payload.userMessage,
      assistantReply: payload.assistantReply,
      existingPreferences: Array.isArray(payload.existingPreferences) ? payload.existingPreferences : [],
    });

    for (const preference of preferences) {
      upsertPersonaPreference(
        personalityId,
        preference.prefType,
        preference.content,
        preference.importance,
        "learned",
        { userId },
      );
    }

    if (preferences.length) {
      prunePersonaPreferences(personalityId, 80, { userId });
    }
    return;
  }

  throw new Error(`Unknown post-turn learning task: ${job.taskType}`);
}

async function processOneJob() {
  const job = claimNextJob();
  if (!job) return false;

  const startedAt = Date.now();
  try {
    await executeJob(job);
    db.prepare(`
      UPDATE post_turn_learning_jobs
      SET status = 'completed',
          payload = '{}',
          lockedAt = NULL,
          lastError = '',
          updatedAt = ?
      WHERE id = ? AND status = 'running' AND lockedAt = ?
    `).run(isoNow(), job.id, job.lockedAt);

    console.info("[PostTurnLearning] completed", {
      jobId: job.id,
      taskType: job.taskType,
      attempt: job.attempts,
      durationMs: Date.now() - startedAt,
      queueDelayMs: Math.max(0, Date.now() - Date.parse(job.createdAt)),
    });
  } catch (error) {
    const message = String(error?.message || error || "unknown error").slice(0, 500);
    const exhausted = job.attempts >= Number(job.maxAttempts || MAX_ATTEMPTS);
    const delayMs = Math.min(60_000, 2_000 * (2 ** Math.max(0, job.attempts - 1)));
    const availableAt = new Date(Date.now() + delayMs).toISOString();

    db.prepare(`
      UPDATE post_turn_learning_jobs
      SET status = ?,
          payload = CASE WHEN ? = 1 THEN '{}' ELSE payload END,
          availableAt = ?,
          lockedAt = NULL,
          lastError = ?,
          updatedAt = ?
      WHERE id = ? AND status = 'running' AND lockedAt = ?
    `).run(
      exhausted ? "failed" : "queued",
      exhausted ? 1 : 0,
      availableAt,
      message,
      isoNow(),
      job.id,
      job.lockedAt,
    );

    console.warn("[PostTurnLearning] task failed", {
      jobId: job.id,
      taskType: job.taskType,
      attempt: job.attempts,
      exhausted,
      durationMs: Date.now() - startedAt,
      error: message,
    });
  }

  return true;
}

export async function runPostTurnLearningQueueBatch() {
  if (workerRunning) return { skipped: true, reason: "already_running" };
  workerRunning = true;
  let processed = 0;

  try {
    while (processed < MAX_BATCH_SIZE) {
      if (!(await processOneJob())) break;
      processed += 1;
    }
    return { skipped: false, processed };
  } finally {
    workerRunning = false;
  }
}

export function startPostTurnLearningWorker() {
  if (workerTimer) return { started: false, reason: "already_started" };

  workerTimer = setInterval(() => {
    runPostTurnLearningQueueBatch().catch((error) => {
      console.error("[PostTurnLearning] worker batch failed", error);
    });
  }, POLL_INTERVAL_MS);
  workerTimer.unref?.();

  runPostTurnLearningQueueBatch().catch((error) => {
    console.error("[PostTurnLearning] initial worker batch failed", error);
  });

  console.info("[PostTurnLearning] worker started", {
    pollIntervalMs: POLL_INTERVAL_MS,
    leaseTimeoutMs: LEASE_TIMEOUT_MS,
    maxAttempts: MAX_ATTEMPTS,
  });
  return { started: true };
}

export function stopPostTurnLearningWorker() {
  if (!workerTimer) return false;
  clearInterval(workerTimer);
  workerTimer = null;
  return true;
}
