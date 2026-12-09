import fs from "node:fs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const TEST_DATABASE_PATH = vi.hoisted(() => {
  const directory = process.env.TEMP || process.env.TMP || ".";
  const base = directory.endsWith("/") || directory.endsWith("\\") ? directory.slice(0, -1) : directory;
  const file = `${base}/voxis-memory-scope-reassign-${process.pid}-${Date.now()}.sqlite`;
  process.env.VOXIS_SQLITE_PATH = file;
  return file;
});

import db from "../db/db.js";
import { reassignLegacyMemoryScope } from "../services/memoryScopeReassignmentService.js";
import { listLegacyMemoryScopeAudit } from "../services/memoryScopeAuditService.js";
import personalityRouter from "../routes/personalityRoutes.js";

const ownerRequest = { voxisUser: { id: 7 }, clerkUserId: "user_7" };
const otherRequest = { voxisUser: { id: 99 }, clerkUserId: "user_99" };

function seedOwner() {
  db.prepare("INSERT INTO users (id, displayName, ageBand, locale) VALUES (7, 'Owner', 'adult', 'en-US')").run();
  db.prepare(`
    INSERT INTO personalities (
      id, name, description, traits, quirks, mood, systemPrompt, ownerId
    ) VALUES (42, 'Scoped Persona', '', '[]', '[]', 'neutral', '', 7)
  `).run();
}

function insertPersonalityMemory(content = "Persona legacy memory.") {
  return Number(db.prepare(`
    INSERT INTO personality_memory (personalityId, memoryType, content, importance, scopeType)
    VALUES (42, 'fact', ?, 6, 'legacy_unscoped')
  `).run(content).lastInsertRowid);
}

function insertUserMemory(content = "User legacy memory.") {
  return Number(db.prepare(`
    INSERT INTO user_memory (userId, memoryType, content, importance, scopeType)
    VALUES (7, 'fact', ?, 6, 'legacy_unscoped')
  `).run(content).lastInsertRowid);
}

function insertCandidate({
  candidateId,
  targetType,
  targetId,
  promotedMemoryId,
  scopeType = "legacy_unscoped",
  scopePersonalityId = null,
  scopeUserId = null,
}) {
  db.prepare(`
    INSERT INTO memory_candidates (
      candidateId, targetType, targetId, content, normalizedContent, memoryType,
      importance, sourceModality, sourceTurnId, extractorName, extractorVersion,
      confidence, provenanceClass, evidenceSummary, lifecycleStatus,
      promotedMemoryId, retryCount, lastError, createdAt, duplicateHash,
      scopeType, scopePersonalityId, scopeUserId
    ) VALUES (?, ?, ?, 'A linked candidate fact.', 'a linked candidate fact.', 'fact',
      6, 'text', 'turn-test-1', 'test', '1', 0.9, 'explicit', 'test evidence',
      'compatibility_bypassed', ?, 0, '', '2026-12-08T00:00:00.000Z',
      ?, ?, ?, ?)
  `).run(
    candidateId,
    targetType,
    targetId,
    promotedMemoryId,
    `hash-${candidateId}`,
    scopeType,
    scopePersonalityId,
    scopeUserId,
  );
}

beforeEach(() => {
  db.prepare("DELETE FROM memory_scope_reassignment_audits").run();
  db.prepare("DELETE FROM memory_candidates").run();
  db.prepare("DELETE FROM personality_memory").run();
  db.prepare("DELETE FROM user_memory").run();
  db.prepare("DELETE FROM personalities").run();
  db.prepare("DELETE FROM users").run();
  seedOwner();
});

afterAll(() => {
  try { db.close(); } catch {}
  try { fs.rmSync(TEST_DATABASE_PATH, { force: true }); } catch {}
});

describe("legacy memory scope reassignment", () => {
  it("registers the authenticated per-record reassignment endpoint", () => {
    const route = personalityRouter.stack.find(
      (layer) => layer.route?.path === "/memory-scope-audit/:recordType/:recordId/reassign",
    );
    expect(route?.route?.methods?.post).toBe(true);
    expect(route?.route?.stack.length).toBeGreaterThan(1);
  });

  it("shows persona and user quarantine rows together in a selected persona audit", () => {
    const personaMemoryId = insertPersonalityMemory();
    const userMemoryId = insertUserMemory();
    insertCandidate({
      candidateId: "audit-persona-candidate",
      targetType: "personality",
      targetId: 42,
      promotedMemoryId: personaMemoryId,
    });
    insertCandidate({
      candidateId: "audit-user-candidate",
      targetType: "user",
      targetId: 7,
      promotedMemoryId: userMemoryId,
    });
    insertCandidate({
      candidateId: "audit-persona-candidate-duplicate",
      targetType: "personality",
      targetId: 42,
      promotedMemoryId: personaMemoryId,
    });
    insertCandidate({
      candidateId: "audit-user-candidate-duplicate",
      targetType: "user",
      targetId: 7,
      promotedMemoryId: userMemoryId,
    });

    const result = listLegacyMemoryScopeAudit({
      req: ownerRequest,
      personalityId: 42,
      limit: 100,
    });

    expect(result).toMatchObject({
      ok: true,
      readOnly: true,
      reassignmentPerformed: false,
      summary: { personalityMemoryCount: 1, userMemoryCount: 1, candidateCount: 4 },
    });
    expect(result.records.filter((record) => record.recordType === "personality_memory")).toHaveLength(1);
    expect(result.records.filter((record) => record.recordType === "user_memory")).toHaveLength(1);
    expect(result.records.filter((record) => record.recordType === "memory_candidate")).toHaveLength(4);
    expect(result.records).toHaveLength(6);
    const personaRecord = result.records.find((record) => record.recordType === "personality_memory");
    const userRecord = result.records.find((record) => record.recordType === "user_memory");
    expect(personaRecord).toMatchObject({
      recordId: personaMemoryId,
      linkedCandidateCount: 2,
    });
    expect(personaRecord.candidateId).toContain("audit-persona-candidate");
    expect(userRecord).toMatchObject({
      recordId: userMemoryId,
      linkedCandidateCount: 2,
    });
    expect(userRecord.candidateId).toContain("audit-user-candidate");
    expect(result.records.every((record) => record.scopeType === "legacy_unscoped")).toBe(true);
  });

  it("assigns one persona memory to the owner's persona scope and synchronizes its candidate ledger", () => {
    const memoryId = insertPersonalityMemory();
    insertCandidate({
      candidateId: "persona-linked",
      targetType: "personality",
      targetId: 42,
      promotedMemoryId: memoryId,
    });

    const result = reassignLegacyMemoryScope({
      req: ownerRequest,
      recordType: "personality_memory",
      recordId: memoryId,
      scopeType: "persona_user",
    });

    expect(result).toMatchObject({
      ok: true,
      recordType: "personality_memory",
      recordId: memoryId,
      scopeType: "persona_user",
      scopeUserId: 7,
      scopePersonalityId: 42,
      linkedCandidateRowsUpdated: 1,
    });
    expect(db.prepare("SELECT scopeType, scopeUserId FROM personality_memory WHERE id = ?").get(memoryId))
      .toEqual({ scopeType: "persona_user", scopeUserId: 7 });
    expect(db.prepare("SELECT scopeType, scopePersonalityId, scopeUserId FROM memory_candidates WHERE candidateId = 'persona-linked'").get())
      .toEqual({ scopeType: "persona_user", scopePersonalityId: 42, scopeUserId: 7 });
    expect(db.prepare("SELECT recordType, recordId, nextScopeType, scopeUserId, scopePersonalityId FROM memory_scope_reassignment_audits").get())
      .toEqual({
        recordType: "personality_memory",
        recordId: memoryId,
        nextScopeType: "persona_user",
        scopeUserId: 7,
        scopePersonalityId: 42,
      });
  });

  it("assigns user memory to global scope and synchronizes the promoted candidate", () => {
    const memoryId = insertUserMemory();
    insertCandidate({
      candidateId: "user-global-linked",
      targetType: "user",
      targetId: 7,
      promotedMemoryId: memoryId,
    });

    const result = reassignLegacyMemoryScope({
      req: ownerRequest,
      recordType: "user_memory",
      recordId: memoryId,
      scopeType: "user_global",
    });

    expect(result).toMatchObject({ ok: true, scopeType: "user_global", scopeUserId: 7, scopePersonalityId: null, linkedCandidateRowsUpdated: 1 });
    expect(db.prepare("SELECT scopeType, scopePersonalityId FROM user_memory WHERE id = ?").get(memoryId))
      .toEqual({ scopeType: "user_global", scopePersonalityId: null });
    expect(db.prepare("SELECT scopeType, scopePersonalityId, scopeUserId FROM memory_candidates WHERE candidateId = 'user-global-linked'").get())
      .toEqual({ scopeType: "user_global", scopePersonalityId: null, scopeUserId: 7 });
  });

  it("assigns user memory to the selected owned persona when explicitly requested", () => {
    const memoryId = insertUserMemory();

    const result = reassignLegacyMemoryScope({
      req: ownerRequest,
      recordType: "user_memory",
      recordId: memoryId,
      scopeType: "persona_user",
      personalityId: 42,
    });

    expect(result).toMatchObject({ ok: true, scopeType: "persona_user", scopeUserId: 7, scopePersonalityId: 42 });
    expect(db.prepare("SELECT scopeType, scopePersonalityId FROM user_memory WHERE id = ?").get(memoryId))
      .toEqual({ scopeType: "persona_user", scopePersonalityId: 42 });
  });

  it("rejects reassignment by a different user without changing the record", () => {
    const memoryId = insertPersonalityMemory();

    const result = reassignLegacyMemoryScope({
      req: otherRequest,
      recordType: "personality_memory",
      recordId: memoryId,
      scopeType: "persona_user",
    });

    expect(result).toMatchObject({ ok: false, statusCode: 404 });
    expect(db.prepare("SELECT scopeType, scopeUserId FROM personality_memory WHERE id = ?").get(memoryId))
      .toEqual({ scopeType: "legacy_unscoped", scopeUserId: null });
    expect(db.prepare("SELECT COUNT(*) AS count FROM memory_scope_reassignment_audits").get().count).toBe(0);
  });

  it("rejects an unowned persona and an unsupported candidate-ledger target", () => {
    const userMemoryId = insertUserMemory();
    const wrongPersona = reassignLegacyMemoryScope({
      req: ownerRequest,
      recordType: "user_memory",
      recordId: userMemoryId,
      scopeType: "persona_user",
      personalityId: 999,
    });
    const candidateTarget = reassignLegacyMemoryScope({
      req: ownerRequest,
      recordType: "memory_candidate",
      recordId: "candidate-only",
      scopeType: "persona_user",
      personalityId: 42,
    });

    expect(wrongPersona).toMatchObject({ ok: false, statusCode: 404 });
    expect(candidateTarget).toMatchObject({ ok: false, statusCode: 400 });
    expect(db.prepare("SELECT scopeType FROM user_memory WHERE id = ?").get(userMemoryId).scopeType)
      .toBe("legacy_unscoped");
  });

  it("does not reassign a memory when a linked candidate already has conflicting scope", () => {
    const memoryId = insertPersonalityMemory();
    insertCandidate({
      candidateId: "persona-conflicting",
      targetType: "personality",
      targetId: 42,
      promotedMemoryId: memoryId,
      scopeType: "user_global",
      scopePersonalityId: null,
      scopeUserId: 7,
    });

    const result = reassignLegacyMemoryScope({
      req: ownerRequest,
      recordType: "personality_memory",
      recordId: memoryId,
      scopeType: "persona_user",
    });

    expect(result).toMatchObject({ ok: false, statusCode: 409 });
    expect(db.prepare("SELECT scopeType FROM personality_memory WHERE id = ?").get(memoryId).scopeType)
      .toBe("legacy_unscoped");
    expect(db.prepare("SELECT COUNT(*) AS count FROM memory_scope_reassignment_audits").get().count).toBe(0);
  });

  it("rejects repeat reassignment and leaves unpromoted candidates in quarantine", () => {
    const memoryId = insertUserMemory();
    insertCandidate({
      candidateId: "unpromoted-candidate",
      targetType: "user",
      targetId: 7,
      promotedMemoryId: null,
    });

    const first = reassignLegacyMemoryScope({
      req: ownerRequest,
      recordType: "user_memory",
      recordId: memoryId,
      scopeType: "user_global",
    });
    const second = reassignLegacyMemoryScope({
      req: ownerRequest,
      recordType: "user_memory",
      recordId: memoryId,
      scopeType: "user_global",
    });

    expect(first.ok).toBe(true);
    expect(second).toMatchObject({ ok: false, statusCode: 409 });
    expect(db.prepare("SELECT scopeType, promotedMemoryId FROM memory_candidates WHERE candidateId = 'unpromoted-candidate'").get())
      .toEqual({ scopeType: "legacy_unscoped", promotedMemoryId: null });
    expect(db.prepare("SELECT COUNT(*) AS count FROM memory_scope_reassignment_audits").get().count).toBe(1);
  });
});
