import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
// This suite performs destructive fixture resets. Select an isolated database
// before any database-backed modules are evaluated; never fall back to the
// application's backend/voxis.sqlite file.
const TEST_DATABASE_PATH = vi.hoisted(() => {
  const tempRoot = process.env.TEMP || process.env.TMP || ".";
  const file = `${tempRoot.replace(/[\\/]$/, "")}/voxis-memory-candidate-${process.pid}-${Date.now()}.sqlite`;
  process.env.VOXIS_SQLITE_PATH = file;
  return file;
});

import db from "../db/db.js";
import {
  approveMemoryCandidate,
  approveMemoryCandidateWithHooks,
  rejectMemoryCandidate,
  listReviewableMemoryCandidates,
  stageMemoryCandidate,
} from "../services/memoryCandidateService.js";
import { insertMemoryCandidate } from "../models/memoryCandidateModel.js";
import { createMemoryCandidate } from "../types/memoryCandidateContract.js";
import { getRelevantUserMemory } from "../models/userMemoryModel.js";
import { listLegacyMemoryScopeAudit } from "../services/memoryScopeAuditService.js";

const execFileAsync = promisify(execFile);

function resetCandidateFixtures() {
  const mainDatabase = db.prepare("PRAGMA database_list").all()
    .find((entry) => entry.name === "main")?.file;
  if (!mainDatabase || path.resolve(mainDatabase) !== path.resolve(TEST_DATABASE_PATH)) {
    throw new Error(`Refusing destructive fixture reset against non-test database: ${mainDatabase || "unknown"}`);
  }
  db.pragma("foreign_keys = OFF");
  db.prepare("DELETE FROM memory_candidates").run();
  db.prepare("DELETE FROM personality_memory").run();
  db.prepare("DELETE FROM user_memory").run();
  db.prepare("DELETE FROM personalities").run();
  db.prepare("DELETE FROM users").run();
  db.pragma("foreign_keys = ON");

  db.prepare(`
    INSERT INTO users (id, displayName, ageBand, locale)
    VALUES (7, 'Kai', 'adult', 'en-US')
  `).run();
  db.prepare(`
    INSERT INTO personalities (
      id, name, description, traits, quirks, mood, systemPrompt, ownerId
    ) VALUES (42, 'Test Persona', '', '[]', '[]', 'neutral', '', 7)
  `).run();
}

function recreateMemoryCandidateTable() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_candidates (
      candidateId TEXT PRIMARY KEY,
      targetType TEXT NOT NULL,
      targetId INTEGER NOT NULL,
      content TEXT NOT NULL,
      normalizedContent TEXT NOT NULL,
      memoryType TEXT NOT NULL DEFAULT 'note',
      importance INTEGER NOT NULL DEFAULT 5,
      sourceModality TEXT NOT NULL,
      sourceTurnId TEXT,
      extractorName TEXT NOT NULL,
      extractorVersion TEXT NOT NULL DEFAULT '1',
      confidence REAL,
      provenanceClass TEXT NOT NULL DEFAULT 'unknown',
      evidenceSummary TEXT NOT NULL DEFAULT '',
      lifecycleStatus TEXT NOT NULL DEFAULT 'pending',
      promotedMemoryId INTEGER,
      retryCount INTEGER NOT NULL DEFAULT 0,
      lastError TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      resolvedAt TEXT,
      duplicateHash TEXT NOT NULL,
      scopeType TEXT NOT NULL DEFAULT 'legacy_unscoped',
      scopePersonalityId INTEGER,
      scopeUserId INTEGER,
      sourceOccurredAt TEXT
    )
  `);
}

function candidate(overrides = {}) {
  return {
    targetType: "user",
    targetId: 7,
    content: "User likes concise answers.",
    memoryType: "preference",
    importance: 7,
    sourceModality: "text",
    sourceTurnId: "turn-text-001",
    extractorName: "userMemoryService",
    extractorVersion: "1",
    confidence: null,
    provenanceClass: "explicit",
    evidenceSummary: "User said they prefer concise answers.",
    lifecycleStatus: "pending",
    ...overrides,
  };
}

function startConcurrencyProcess(databaseFile, candidateId, operation) {
  const script = `
    process.env.VOXIS_SQLITE_PATH = process.argv[1];
    const { approveMemoryCandidateWithHooks, rejectMemoryCandidate } = await import('./services/memoryCandidateService.js');
    process.stdout.write('READY\\n');
    await new Promise((resolve) => {
      let input = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (chunk) => {
        input += chunk;
        if (input.includes('\\n')) resolve();
      });
    });
    const req = { voxisUser: { id: 7 }, clerkUserId: 'user_7' };
    const result = process.argv[3] === 'reject'
      ? rejectMemoryCandidate({ req, candidateId: process.argv[2] })
      : approveMemoryCandidateWithHooks({ req, candidateId: process.argv[2] });
    process.stdout.write(JSON.stringify(result) + '\\n');
  `;

  const child = spawn(process.execPath, ["--input-type=module", "--eval", script, databaseFile, candidateId, operation], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  let readySignaled = false;
  let resolveReady;
  let rejectReady;
  let resolveResult;
  let rejectResult;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const result = new Promise((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  result.catch(() => {});

  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
    if (!readySignaled && stdout.includes("READY\n")) {
      readySignaled = true;
      resolveReady();
    }
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  child.on("error", (error) => {
    rejectReady(error);
    rejectResult(error);
  });
  child.on("close", (code) => {
    if (!readySignaled) rejectReady(new Error(`Concurrency child exited before READY: ${stderr}`));
    if (code !== 0) {
      rejectResult(new Error(`Concurrency child exited with code ${code}: ${stderr}`));
      return;
    }
    const resultLine = stdout.split(/\r?\n/).find((line) => line && line !== "READY");
    try {
      resolveResult(JSON.parse(resultLine));
    } catch (error) {
      rejectResult(new Error(`Could not parse concurrency child result: ${error.message}; output: ${stdout}`));
    }
  });

  return {
    ready,
    result,
    release: () => child.stdin.end("release\n"),
  };
}

async function initializeConcurrencyDatabase(databaseFile) {
  const script = `
    process.env.VOXIS_SQLITE_PATH = process.argv[1];
    const { default: db } = await import('./db/db.js');
    db.prepare("INSERT OR IGNORE INTO users (id, displayName) VALUES (7, 'Kai')").run();
  `;
  await execFileAsync(process.execPath, ["--input-type=module", "--eval", script, databaseFile]);
}

function req() {
  return { voxisUser: { id: 7 }, clerkUserId: "user_7" };
}

describe("memory candidate service", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "off");
    resetCandidateFixtures();
  });

  afterAll(() => {
    db.close();
    for (const suffix of ["", "-wal", "-shm"]) {
      fs.rmSync(`${TEST_DATABASE_PATH}${suffix}`, { force: true });
    }
    vi.unstubAllEnvs();
  });

  it("creates a validated candidate envelope", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const result = stageMemoryCandidate(candidate());

    expect(result).toMatchObject({ ok: true, lifecycleStatus: "pending", duplicate: false });
    expect(result.candidateId).toBeTruthy();
    const row = db.prepare("SELECT * FROM memory_candidates WHERE candidateId = ?").get(result.candidateId);
    expect(row).toMatchObject({
      targetType: "user",
      targetId: 7,
      sourceModality: "text",
      sourceTurnId: "turn-text-001",
      provenanceClass: "explicit",
      confidence: null,
      lifecycleStatus: "pending",
    });
  });

  it("lists only scoped review candidates owned by the authenticated actor", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const userCandidate = stageMemoryCandidate(candidate({
      content: "User-global review candidate.",
      scopeType: "user_global",
      scopeUserId: 7,
    }));
    const personaCandidate = stageMemoryCandidate(candidate({
      targetType: "personality",
      targetId: 42,
      content: "Persona-scoped review candidate.",
      scopeType: "persona_user",
      scopePersonalityId: 42,
      scopeUserId: 7,
    }));
    const legacyCandidate = stageMemoryCandidate(candidate({
      content: "Legacy unscoped candidate.",
      scopeType: "legacy_unscoped",
      scopeUserId: null,
    }));
    const foreignScopeCandidate = stageMemoryCandidate(candidate({
      content: "Candidate with foreign user scope.",
      scopeType: "user_global",
      scopeUserId: 8,
    }));

    expect(userCandidate.lifecycleStatus).toBe("pending");
    expect(personaCandidate.lifecycleStatus).toBe("pending");
    expect(legacyCandidate.lifecycleStatus).toBe("pending");

    const result = listReviewableMemoryCandidates({ req: req() });
    expect(result.ok).toBe(true);
    expect(result.candidates.map((row) => row.candidateId)).toEqual(
      expect.arrayContaining([userCandidate.candidateId, personaCandidate.candidateId]),
    );
    expect(result.candidates.map((row) => row.candidateId)).not.toContain(legacyCandidate.candidateId);
    expect(result.candidates.map((row) => row.candidateId)).not.toContain(foreignScopeCandidate.candidateId);
    expect(approveMemoryCandidate({ req: req(), candidateId: foreignScopeCandidate.candidateId }))
      .toMatchObject({ ok: false, statusCode: 404 });

    const personaOnly = listReviewableMemoryCandidates({ req: req(), personalityId: 42 });
    expect(personaOnly.candidates.map((row) => row.candidateId)).toEqual(
      expect.arrayContaining([personaCandidate.candidateId, userCandidate.candidateId]),
    );

    const foreignActor = listReviewableMemoryCandidates({
      req: { voxisUser: { id: 8 }, clerkUserId: "user_8" },
      personalityId: 42,
    });
    expect(foreignActor).toMatchObject({ ok: false, statusCode: 404 });
  });

  it("provides a read-only legacy scope audit without inferring reassignment", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    db.prepare(`
      INSERT INTO personality_memory (personalityId, memoryType, content, importance, scopeType)
      VALUES (42, 'note', 'Legacy persona fact.', 7, 'legacy_unscoped')
    `).run();
    db.prepare(`
      INSERT INTO user_memory (userId, memoryType, content, importance, scopeType)
      VALUES (7, 'note', 'Legacy user fact.', 6, 'legacy_unscoped')
    `).run();
    const staged = stageMemoryCandidate(candidate({
      targetType: "personality",
      targetId: 42,
      content: "Legacy candidate requiring scope review.",
      provenanceClass: "unknown",
      scopeType: "legacy_unscoped",
      scopePersonalityId: null,
      scopeUserId: null,
    }));

    const result = listLegacyMemoryScopeAudit({ req: req(), personalityId: 42 });
    expect(result).toMatchObject({
      ok: true,
      readOnly: true,
      reassignmentPerformed: false,
      summary: { personalityMemoryCount: 1, userMemoryCount: 1, candidateCount: 1 },
    });
    expect(result.records.map((row) => row.recordType)).toEqual(
      expect.arrayContaining(["personality_memory", "memory_candidate"]),
    );
    expect(result.records.map((row) => row.recordId)).toContain(staged.candidateId);
    expect(result.records.every((row) => String(row.ambiguity).length > 0)).toBe(true);

    expect(listLegacyMemoryScopeAudit({ req: { voxisUser: { id: 8 } }, personalityId: 42 }))
      .toMatchObject({ ok: false, statusCode: 404 });
    expect(listLegacyMemoryScopeAudit({ req: null })).toMatchObject({ ok: false, statusCode: 401 });
  });

  it("normalizes an omitted source turn ID to null", () => {
    const result = createMemoryCandidate({
      targetType: "user",
      targetId: 7,
      content: "User likes concise answers.",
      sourceModality: "text",
      extractorName: "userMemoryService",
    });

    expect(result.sourceTurnId).toBeNull();
  });

  it("supports explicitly user-global candidate memories across personas", async () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const staged = stageMemoryCandidate(candidate({
      content: "User prefers concise answers.",
      scopeType: "user_global",
      scopeUserId: 7,
      sourceOccurredAt: "2026-10-25T18:42:00.000Z",
    }));

    expect(staged.lifecycleStatus).toBe("pending");
    const approved = approveMemoryCandidate({ req: req(), candidateId: staged.candidateId });
    expect(approved).toMatchObject({ ok: true, lifecycleStatus: "approved" });

    const memories = await getRelevantUserMemory(7, "concise answers", 4, { personalityId: 42 });
    expect(memories).toEqual(expect.arrayContaining([
      expect.objectContaining({
        content: "User prefers concise answers.",
        scopeType: "user_global",
        sourceOccurredAt: "2026-10-25T18:42:00.000Z",
      }),
    ]));
  });

  it("preserves default-off compatibility writes", () => {
    const result = stageMemoryCandidate(candidate());

    expect(result).toMatchObject({ ok: true, lifecycleStatus: "compatibility_bypassed" });
    expect(db.prepare("SELECT content FROM user_memory WHERE userId = 7").all())
      .toEqual([{ content: "User likes concise answers." }]);
  });

  it("compatibility-promotes ordinary inferred facts while preserving their provenance", async () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "off");
    const staged = stageMemoryCandidate(candidate({
      content: "The user likes quiet workspaces.",
      memoryType: "preference",
      importance: 7,
      provenanceClass: "inferred",
      scopeType: "persona_user",
      scopePersonalityId: 42,
      scopeUserId: 7,
    }));

    expect(staged).toMatchObject({ ok: true, lifecycleStatus: "compatibility_bypassed" });
    const durable = db.prepare("SELECT importance FROM user_memory WHERE id = ?")
      .get(staged.promotedMemoryId);
    expect(durable.importance).toBe(7);
    const retrieved = await getRelevantUserMemory(7, "quiet workspaces", 4, { personalityId: 42 });
    expect(retrieved).toEqual(expect.arrayContaining([
      expect.objectContaining({
        content: "The user likes quiet workspaces.",
        provenanceClass: "inferred",
      }),
    ]));
  });

  it("keeps inferred candidates pending when review mode is otherwise disabled", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "off");
    const staged = stageMemoryCandidate(candidate({
      content: "The user may be frustrated with the current project.",
      memoryType: "emotional_interpretation",
      importance: 10,
      provenanceClass: "inferred",
    }));

    expect(staged).toMatchObject({ ok: true, lifecycleStatus: "pending", promotedMemoryId: null });
    expect(db.prepare("SELECT id FROM user_memory WHERE userId = 7").all()).toEqual([]);
    expect(db.prepare("SELECT provenanceClass, importance FROM memory_candidates WHERE candidateId = ?")
      .get(staged.candidateId)).toMatchObject({ provenanceClass: "inferred", importance: 10 });
  });

  it("caps human-approved inferred memories below the durable-anchor threshold", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "off");
    const staged = stageMemoryCandidate(candidate({
      content: "The user may be frustrated with the current project.",
      memoryType: "emotional_interpretation",
      importance: 10,
      provenanceClass: "inferred",
    }));
    const approved = approveMemoryCandidate({ req: req(), candidateId: staged.candidateId });

    expect(approved).toMatchObject({ ok: true, lifecycleStatus: "approved" });
    const durable = db.prepare("SELECT importance FROM user_memory WHERE id = ?")
      .get(approved.promotedMemoryId);
    expect(durable.importance).toBe(8);
  });

  it("does not fall back to legacy promotion if inferred candidate staging fails", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "off");
    db.exec("DROP TABLE IF EXISTS memory_candidates");
    try {
      const result = stageMemoryCandidate(candidate({
        content: "The user may be frustrated with the current project.",
        importance: 6,
        provenanceClass: "inferred",
      }));
      expect(result).toMatchObject({
        ok: false,
        lifecycleStatus: "compatibility_failed",
        reason: "candidate_staging_failed",
      });
      expect(db.prepare("SELECT id FROM user_memory WHERE userId = 7").all()).toEqual([]);
    } finally {
      recreateMemoryCandidateTable();
    }
  });

  it("stages review-mode candidates without promoting durable memory", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const result = stageMemoryCandidate(candidate({ sourceModality: "voice", sourceTurnId: "turn-voice-001" }));

    expect(result.lifecycleStatus).toBe("pending");
    expect(db.prepare("SELECT id FROM user_memory WHERE userId = 7").all()).toEqual([]);
  });

  it("falls back to legacy persistence when staging fails in compatibility mode", () => {
    db.exec("DROP TABLE IF EXISTS memory_candidates");
    try {
      const result = stageMemoryCandidate(candidate());
      expect(result).toMatchObject({
        ok: true,
        lifecycleStatus: "compatibility_bypassed",
        candidatePersisted: false,
      });
      expect(db.prepare("SELECT content FROM user_memory WHERE userId = 7").all())
        .toEqual([{ content: "User likes concise answers." }]);
    } finally {
      recreateMemoryCandidateTable();
    }
  });

  it("does not fall back to legacy persistence when review staging fails", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    db.exec("DROP TABLE IF EXISTS memory_candidates");
    try {
      const result = stageMemoryCandidate(candidate());
      expect(result).toMatchObject({
        ok: false,
        lifecycleStatus: "compatibility_failed",
        reason: "candidate_staging_failed",
      });
      expect(db.prepare("SELECT id FROM user_memory WHERE userId = 7").all()).toEqual([]);
    } finally {
      recreateMemoryCandidateTable();
    }
  });

  it("falls back to compatibility bypass after compatibility promotion failure", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "off");
    const result = stageMemoryCandidate(candidate(), {
      beforeLifecycleUpdate: () => {
        throw new Error("Injected compatibility lifecycle failure.");
      },
    });

    expect(result.lifecycleStatus).toBe("compatibility_bypassed");
    expect(db.prepare("SELECT content FROM user_memory WHERE userId = 7").all())
      .toEqual([{ content: "User likes concise answers." }]);
  });

  it("deduplicates candidate IDs by scoped target, type, and normalized content", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const first = stageMemoryCandidate(candidate());
    const second = stageMemoryCandidate(candidate({ content: "  User   likes concise answers. " }));

    expect(second.duplicate).toBe(true);
    expect(second.candidateId).toBe(first.candidateId);
    expect(db.prepare("SELECT COUNT(*) AS count FROM memory_candidates").get().count).toBe(1);
  });

  it("normalizes memory-type case for candidate duplicates", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");

    const first = stageMemoryCandidate(candidate({ memoryType: "Preference", content: "Case normalized fact." }));
    const second = stageMemoryCandidate(candidate({ memoryType: " preference ", content: "Case normalized fact." }));

    expect(second.duplicate).toBe(true);
    expect(second.candidateId).toBe(first.candidateId);
  });

  it("does not collapse identical content across different memory types", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");

    const preference = stageMemoryCandidate(candidate({ memoryType: "preference", content: "Shared content." }));
    const fact = stageMemoryCandidate(candidate({ memoryType: "fact", content: "Shared content." }));

    expect(preference.duplicate).toBe(false);
    expect(fact.duplicate).toBe(false);
    expect(preference.candidateId).not.toBe(fact.candidateId);
  });

  it("normalizes memory-type case for duplicate candidates", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const first = stageMemoryCandidate(candidate({ memoryType: "Preference", content: "Case test fact." }));
    const second = stageMemoryCandidate(candidate({ memoryType: " preference ", content: "Case test fact." }));

    expect(second.duplicate).toBe(true);
    expect(second.candidateId).toBe(first.candidateId);
  });

  it("keeps identical content distinct across memory types", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const preference = stageMemoryCandidate(candidate({ memoryType: "Preference", content: "Shared content." }));
    const fact = stageMemoryCandidate(candidate({ memoryType: "Fact", content: "Shared content." }));

    expect(preference.duplicate).toBe(false);
    expect(fact.duplicate).toBe(false);
    expect(preference.candidateId).not.toBe(fact.candidateId);
  });

  it("does not reuse rejected or compatibility_failed candidates as duplicates", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");

    const rejected = stageMemoryCandidate(candidate({ content: "Previously rejected fact." }));
    rejectMemoryCandidate({ req: req(), candidateId: rejected.candidateId });
    const retriedAfterReject = stageMemoryCandidate(candidate({ content: "Previously rejected fact." }));
    expect(retriedAfterReject.duplicate).toBe(false);

    const failed = stageMemoryCandidate(candidate({ content: "Previously failed fact." }));
    db.prepare(`
      UPDATE memory_candidates
      SET lifecycleStatus = 'compatibility_failed'
      WHERE candidateId = ?
    `).run(failed.candidateId);
    const retriedAfterFailure = stageMemoryCandidate(candidate({ content: "Previously failed fact." }));
    expect(retriedAfterFailure.duplicate).toBe(false);
  });

  it("reuses approved and compatibility_bypassed terminal candidate duplicates", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");

    const approved = stageMemoryCandidate(candidate({ content: "Approved terminal fact." }));
    db.prepare(`
      UPDATE memory_candidates
      SET lifecycleStatus = 'approved', promotedMemoryId = 55
      WHERE candidateId = ?
    `).run(approved.candidateId);
    const approvedDuplicate = stageMemoryCandidate(candidate({ content: "Approved terminal fact." }));
    expect(approvedDuplicate).toMatchObject({ lifecycleStatus: "approved", promotedMemoryId: 55, duplicate: true });

    const bypassed = stageMemoryCandidate(candidate({ content: "Bypassed terminal fact." }));
    db.prepare(`
      UPDATE memory_candidates
      SET lifecycleStatus = 'compatibility_bypassed', promotedMemoryId = 56
      WHERE candidateId = ?
    `).run(bypassed.candidateId);
    const bypassedDuplicate = stageMemoryCandidate(candidate({ content: "Bypassed terminal fact." }));
    expect(bypassedDuplicate).toMatchObject({ lifecycleStatus: "compatibility_bypassed", promotedMemoryId: 56, duplicate: true });
  });

  it("returns an existing durable memory for a scoped normalized duplicate", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const existingId = Number(db.prepare(`
      INSERT INTO user_memory (userId, memoryType, content, importance)
      VALUES (7, 'preference', 'User likes concise answers.', 7)
    `).run().lastInsertRowid);
    const staged = stageMemoryCandidate(candidate({ content: "  User   likes concise answers. " }));

    const approved = approveMemoryCandidate({ req: req(), candidateId: staged.candidateId });

    expect(approved).toMatchObject({ ok: true, lifecycleStatus: "approved", promotedMemoryId: existingId, durableDuplicate: true });
    expect(db.prepare("SELECT COUNT(*) AS count FROM user_memory WHERE userId = 7").get().count).toBe(1);
  });

  it("rejects without changing durable memory", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const staged = stageMemoryCandidate(candidate());

    const rejected = rejectMemoryCandidate({ req: req(), candidateId: staged.candidateId });

    expect(rejected).toMatchObject({ ok: true, lifecycleStatus: "rejected" });
    expect(db.prepare("SELECT id FROM user_memory WHERE userId = 7").all()).toEqual([]);
    expect(rejectMemoryCandidate({ req: req(), candidateId: staged.candidateId }).ok).toBe(false);
  });

  it("rolls back a failed promotion and records promotion_failed", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const staged = stageMemoryCandidate(candidate());

    const failed = approveMemoryCandidateWithHooks({
      req: req(),
      candidateId: staged.candidateId,
      beforeLifecycleUpdate: () => {
        throw new Error("Injected lifecycle update failure.");
      },
    });

    expect(failed.lifecycleStatus).toBe("promotion_failed");
    expect(failed.failureStateRecordingFailed).toBe(false);
    expect(db.prepare("SELECT id FROM user_memory WHERE userId = 7").all()).toEqual([]);
    expect(db.prepare("SELECT lifecycleStatus, retryCount FROM memory_candidates WHERE candidateId = ?").get(staged.candidateId))
      .toMatchObject({ lifecycleStatus: "promotion_failed", retryCount: 1 });

    const retried = approveMemoryCandidate({ req: req(), candidateId: staged.candidateId });
    expect(retried).toMatchObject({ ok: true, lifecycleStatus: "approved" });
    expect(db.prepare("SELECT id FROM user_memory WHERE userId = 7").all()).toHaveLength(1);
  });

  it("makes two competing approvals idempotent and creates one durable memory", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const staged = stageMemoryCandidate(candidate());

    const first = approveMemoryCandidate({ req: req(), candidateId: staged.candidateId });
    const second = approveMemoryCandidate({ req: req(), candidateId: staged.candidateId });

    expect(first.ok).toBe(true);
    expect(second).toMatchObject({ ok: true, lifecycleStatus: "approved", idempotent: true });
    expect(second.promotedMemoryId).toBe(first.promotedMemoryId);
    expect(db.prepare("SELECT id FROM user_memory WHERE userId = 7").all()).toHaveLength(1);
  });

  it("uses independent processes for competing approvals", async () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "voxis-candidate-concurrency-"));
    const file = path.join(directory, "candidate.sqlite");
    await initializeConcurrencyDatabase(file);
    const conn1 = new Database(file);
    const conn2 = new Database(file);
    try {
      const staged = insertMemoryCandidate(candidate(), conn1);

      const processes = [
        startConcurrencyProcess(file, staged.candidate.candidateId, "approve"),
        startConcurrencyProcess(file, staged.candidate.candidateId, "approve"),
      ];
      await Promise.all(processes.map((process) => process.ready));
      processes.forEach((process) => process.release());
      const [firstResult, secondResult] = await Promise.all(processes.map((process) => process.result));

      expect(firstResult.ok).toBe(true);
      expect(secondResult).toMatchObject({ ok: true, lifecycleStatus: "approved" });
      expect(conn1.prepare("SELECT COUNT(*) AS count FROM user_memory").get().count).toBe(1);
      expect(conn2.prepare("SELECT lifecycleStatus FROM memory_candidates WHERE candidateId = ?").get(staged.candidate.candidateId).lifecycleStatus).toBe("approved");
    } finally {
      conn1.close();
      conn2.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("uses independent processes for an approval versus rejection race", async () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "voxis-candidate-race-"));
    const file = path.join(directory, "candidate.sqlite");
    await initializeConcurrencyDatabase(file);
    const conn1 = new Database(file);
    const conn2 = new Database(file);
    try {
      const staged = insertMemoryCandidate(candidate({ content: "Lifecycle race fact." }), conn1);

      const processes = [
        startConcurrencyProcess(file, staged.candidate.candidateId, "approve"),
        startConcurrencyProcess(file, staged.candidate.candidateId, "reject"),
      ];
      await Promise.all(processes.map((process) => process.ready));
      processes.forEach((process) => process.release());
      const [approvalResult, rejectionResult] = await Promise.all(processes.map((process) => process.result));

      const terminal = conn1.prepare("SELECT lifecycleStatus, promotedMemoryId FROM memory_candidates WHERE candidateId = ?").get(staged.candidate.candidateId);
      const durableCount = conn1.prepare("SELECT COUNT(*) AS count FROM user_memory").get().count;
      const acceptedResults = [approvalResult, rejectionResult].filter((result) => result.ok).length;

      expect(acceptedResults).toBe(1);
      expect(["approved", "rejected"]).toContain(terminal.lifecycleStatus);
      expect(durableCount).toBe(terminal.lifecycleStatus === "approved" ? 1 : 0);
    } finally {
      conn1.close();
      conn2.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("keeps identical user content distinct across memory types", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    db.prepare(`
      INSERT INTO user_memory (userId, memoryType, content, importance)
      VALUES (7, 'preference', 'Shared durable fact.', 7)
    `).run();

    const staged = stageMemoryCandidate(candidate({
      memoryType: "fact",
      content: "Shared durable fact.",
    }));
    approveMemoryCandidate({ req: req(), candidateId: staged.candidateId });

    expect(db.prepare(`
      SELECT memoryType FROM user_memory WHERE userId = 7 AND content = 'Shared durable fact.' ORDER BY id
    `).all()).toEqual([{ memoryType: "preference" }, { memoryType: "fact" }]);
  });

  it("keeps identical personality content distinct across memory types", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    db.prepare(`
      INSERT INTO personality_memory (personalityId, memoryType, content, importance)
      VALUES (42, 'preference', 'Shared persona fact.', 7)
    `).run();

    const staged = stageMemoryCandidate(candidate({
      targetType: "personality",
      targetId: 42,
      memoryType: "fact",
      content: "Shared persona fact.",
    }));
    approveMemoryCandidate({ req: req(), candidateId: staged.candidateId });

    expect(db.prepare(`
      SELECT memoryType FROM personality_memory WHERE personalityId = 42 AND content = 'Shared persona fact.' ORDER BY id
    `).all()).toEqual([{ memoryType: "preference" }, { memoryType: "fact" }]);
  });

  it("allows admin approval only when the target personality exists", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    vi.stubEnv("VOXIS_LOCAL", "true");
    const staged = stageMemoryCandidate(candidate({
      targetType: "personality",
      targetId: 42,
      content: "Admin existing persona fact.",
      memoryType: "fact",
    }));

    const approved = approveMemoryCandidate({
      req: { voxisUser: { id: 99 }, clerkUserId: "admin_99" },
      candidateId: staged.candidateId,
    });

    const nonexistent = stageMemoryCandidate(candidate({
      targetType: "personality",
      targetId: 404,
      content: "Admin missing persona fact.",
      memoryType: "fact",
    }));
    const blocked = approveMemoryCandidate({
      req: { voxisUser: { id: 99 }, clerkUserId: "admin_99" },
      candidateId: nonexistent.candidateId,
    });

    expect(approved.ok).toBe(true);
    expect(blocked).toMatchObject({ ok: false, statusCode: 404 });
  });

  it("stores unavailable source-turn provenance as SQL NULL", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const staged = stageMemoryCandidate(candidate({ sourceTurnId: null }));

    expect(staged.lifecycleStatus).toBe("pending");
    const row = db.prepare("SELECT sourceTurnId FROM memory_candidates WHERE candidateId = ?").get(staged.candidateId);
    expect(row.sourceTurnId).toBeNull();
  });

  it("rejects persona approval without target ownership", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const staged = stageMemoryCandidate(candidate({
      targetType: "personality",
      targetId: 42,
      content: "Persona fact.",
      memoryType: "fact",
    }));

    const result = approveMemoryCandidate({
      req: { voxisUser: { id: 99 }, clerkUserId: "user_99" },
      candidateId: staged.candidateId,
    });

    expect(result.ok).toBe(false);
    expect(result.statusCode).toBe(404);
  });

  it("rejects user approval for another user", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const staged = stageMemoryCandidate(candidate());

    const result = approveMemoryCandidate({
      req: { voxisUser: { id: 99 }, clerkUserId: "user_99" },
      candidateId: staged.candidateId,
    });

    expect(result.ok).toBe(false);
    expect(result.statusCode).toBe(404);
  });

  it("preserves persona and user candidate modality and source turn metadata", () => {
    vi.stubEnv("VOXIS_EXPERIMENT_MEMORY_REVIEW", "on");
    const user = stageMemoryCandidate(candidate({ sourceModality: "text", sourceTurnId: "text-turn" }));
    const persona = stageMemoryCandidate(candidate({
      targetType: "personality",
      targetId: 42,
      content: "Test Persona likes exact data.",
      memoryType: "fact",
      sourceModality: "voice",
      sourceTurnId: "voice-turn",
    }));

    expect(db.prepare("SELECT sourceModality, sourceTurnId FROM memory_candidates WHERE candidateId = ?").get(user.candidateId))
      .toEqual({ sourceModality: "text", sourceTurnId: "text-turn" });
    expect(db.prepare("SELECT sourceModality, sourceTurnId FROM memory_candidates WHERE candidateId = ?").get(persona.candidateId))
      .toEqual({ sourceModality: "voice", sourceTurnId: "voice-turn" });
  });
});
