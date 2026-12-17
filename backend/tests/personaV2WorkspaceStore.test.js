import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadPersonaV2Contract, normalizePersonaV2Envelope } from "../services/personaV2Normalization.js";
import { createPersonaV2WorkspaceStore } from "../services/personaV2WorkspaceStore.js";

let db;
let store;
let contract;
let sequence;
let tempDir;
const fixedTime = "2026-12-13T06:45:00.000Z";

function envelope(name = "Workspace Persona", traits = []) {
  const result = normalizePersonaV2Envelope({
    spec: {
      identity: { name, description: "Isolated workspace fixture." },
      behavior: { traits },
    },
  }, contract);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.value;
}

beforeEach(async () => {
  db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  sequence = 0;
  contract = await loadPersonaV2Contract();
  store = createPersonaV2WorkspaceStore({
    db,
    clock: () => fixedTime,
    idFactory: () => `workspace-${++sequence}`,
  });
});

afterEach(() => {
  db?.close();
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

describe("Persona V2 persistent workspace store", () => {
  it("migrates the legacy CREATE_PERSONA constraint without losing workspace or dependent data", () => {
    const legacyDb = new Database(":memory:");
    try {
      legacyDb.pragma("foreign_keys = ON");
      legacyDb.exec(`
        CREATE TABLE persona_v2_workspaces (
          id TEXT PRIMARY KEY,
          ownerId INTEGER NOT NULL,
          operation TEXT NOT NULL CHECK (operation IN ('CREATE_PERSONA', 'MODIFY_PERSONA')),
          personaId INTEGER,
          baseRevision INTEGER,
          schemaVersion INTEGER NOT NULL DEFAULT 1 CHECK (schemaVersion = 1),
          status TEXT NOT NULL DEFAULT 'draft'
            CHECK (status IN ('draft', 'needs_clarification', 'validated', 'authorized', 'applied', 'archived')),
          version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
          baseEnvelope TEXT,
          workingEnvelope TEXT NOT NULL,
          validationIssues TEXT NOT NULL DEFAULT '[]',
          createdAt TEXT NOT NULL,
          updatedAt TEXT NOT NULL,
          authorizedAt TEXT,
          appliedAt TEXT,
          archivedAt TEXT,
          CHECK (
            (operation = 'CREATE_PERSONA' AND personaId IS NULL AND baseEnvelope IS NULL)
            OR
            (operation = 'MODIFY_PERSONA' AND personaId IS NOT NULL AND baseEnvelope IS NOT NULL)
          )
        );
        CREATE TABLE legacy_workspace_child (
          id INTEGER PRIMARY KEY,
          workspaceId TEXT NOT NULL REFERENCES persona_v2_workspaces(id)
        );
      `);

      const savedEnvelope = envelope("Legacy Authorized Persona");
      legacyDb.prepare(`
        INSERT INTO persona_v2_workspaces (
          id, ownerId, operation, personaId, baseRevision, schemaVersion, status,
          version, baseEnvelope, workingEnvelope, validationIssues, createdAt,
          updatedAt, authorizedAt
        ) VALUES (?, ?, 'CREATE_PERSONA', NULL, NULL, 1, 'authorized', 3, NULL, ?, '[]', ?, ?, ?)
      `).run(
        "legacy-create-workspace",
        11,
        JSON.stringify(savedEnvelope),
        fixedTime,
        fixedTime,
        fixedTime,
      );
      legacyDb.prepare("INSERT INTO legacy_workspace_child (id, workspaceId) VALUES (1, ?)")
        .run("legacy-create-workspace");

      const migratedStore = createPersonaV2WorkspaceStore({ db: legacyDb, clock: () => fixedTime });
      const preserved = migratedStore.getWorkspace("legacy-create-workspace", 11);
      expect(preserved.status).toBe("authorized");
      expect(preserved.version).toBe(3);
      expect(preserved.personaId).toBeNull();
      expect(preserved.workingEnvelope.spec.identity.name).toBe("Legacy Authorized Persona");
      expect(legacyDb.prepare("SELECT workspaceId FROM legacy_workspace_child WHERE id = 1").get().workspaceId)
        .toBe("legacy-create-workspace");

      const applied = migratedStore.applyWorkspace({
        id: "legacy-create-workspace",
        ownerId: 11,
        expectedVersion: 3,
        applyCanonical: () => ({ personaId: 9002 }),
      });
      expect(applied.status).toBe("applied");
      expect(applied.personaId).toBe(9002);
      expect(legacyDb.pragma("foreign_key_check")).toEqual([]);
    } finally {
      legacyDb.close();
    }
  });

  it("creates isolated CREATE and MODIFY workspaces with initial revision and event", () => {
    const created = store.createWorkspace({
      ownerId: 11,
      operation: "CREATE_PERSONA",
      envelope: envelope("New Persona"),
    });
    const base = envelope("Existing Persona", ["curious"]);
    const modified = store.createWorkspace({
      ownerId: 11,
      operation: "MODIFY_PERSONA",
      personaId: 501,
      baseRevision: 4,
      baseEnvelope: base,
      envelope: base,
    });

    expect(created.id).toBe("workspace-1");
    expect(created.status).toBe("draft");
    expect(created.version).toBe(1);
    expect(created.personaId).toBeNull();
    expect(modified.operation).toBe("MODIFY_PERSONA");
    expect(modified.personaId).toBe(501);
    expect(modified.baseRevision).toBe(4);
    expect(modified.baseFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(modified.baseEnvelope.spec.identity.name).toBe("Existing Persona");
    expect(store.getRevisions(created.id, 11)).toHaveLength(1);
    expect(store.getEvents(created.id, 11)[0].eventType).toBe("workspace.created");
  });

  it("rejects invalid operation shapes and non-normalized envelopes", () => {
    expect(() => store.createWorkspace({
      ownerId: 11,
      operation: "CREATE_PERSONA",
      personaId: 501,
      envelope: envelope(),
    })).toThrow("cannot have an active persona");
    expect(() => store.createWorkspace({
      ownerId: 11,
      operation: "MODIFY_PERSONA",
      personaId: 501,
      envelope: envelope(),
    })).toThrow("Base persona envelope");
    expect(() => store.createWorkspace({
      ownerId: 11,
      operation: "CREATE_PERSONA",
      envelope: { schemaVersion: 2, spec: {}, provenance: {} },
    })).toThrow("normalized schema v1");
  });

  it("enforces owner-scoped reads and lists without revealing another user's workspace", () => {
    const workspace = store.createWorkspace({
      ownerId: 11,
      operation: "CREATE_PERSONA",
      envelope: envelope(),
    });
    expect(() => store.getWorkspace(workspace.id, 12)).toThrow("not found");
    expect(() => store.getRevisions(workspace.id, 12)).toThrow("not found");
    expect(() => store.getConversation(workspace.id, 12)).toThrow("not found");
    expect(() => store.appendConversation({
      id: workspace.id, ownerId: 11, expectedVersion: 1,
      turns: [{ role: "system", content: "Not allowed." }],
    })).toThrow("role user or assistant");
    expect(store.listWorkspaces(12)).toEqual([]);
    expect(store.listWorkspaces(11)).toHaveLength(1);
  });

  it("persists draft revisions and enforces optimistic concurrency", () => {
    const workspace = store.createWorkspace({
      ownerId: 11,
      operation: "CREATE_PERSONA",
      envelope: envelope(),
    });
    const updated = store.saveDraft({
      id: workspace.id,
      ownerId: 11,
      expectedVersion: 1,
      envelope: envelope("Updated Persona", ["witty"]),
      note: "Clarified traits.",
    });

    expect(updated.version).toBe(2);
    expect(updated.workingEnvelope.spec.identity.name).toBe("Updated Persona");
    expect(store.getRevisions(workspace.id, 11).map((revision) => revision.kind))
      .toEqual(["created", "draft_saved"]);
    expect(() => store.saveDraft({
      id: workspace.id,
      ownerId: 11,
      expectedVersion: 1,
      envelope: envelope("Stale write"),
    })).toThrow("version conflict");
  });

  it("requires validation before authorization and explicit authorization before apply", () => {
    const workspace = store.createWorkspace({
      ownerId: 11,
      operation: "CREATE_PERSONA",
      envelope: envelope(),
    });
    expect(() => store.authorizeWorkspace({
      id: workspace.id,
      ownerId: 11,
      expectedVersion: 1,
      confirmation: "I approve this",
    })).toThrow("Only a validated");

    const failed = store.recordValidation({
      id: workspace.id,
      ownerId: 11,
      expectedVersion: 1,
      ok: false,
      issues: [{ path: "spec.identity.name", message: "Needs clarification." }],
    });
    expect(failed.status).toBe("needs_clarification");
    expect(failed.validationIssues).toHaveLength(1);
    expect(store.getEvents(workspace.id, 11).at(-1)).toEqual(expect.objectContaining({
      eventType: "workspace.validation_failed",
      fromStatus: "draft",
      toStatus: "needs_clarification",
      detail: { issueCount: 1 },
    }));
    expect(() => store.authorizeWorkspace({
      id: workspace.id,
      ownerId: 11,
      expectedVersion: failed.version,
      confirmation: "I authorize this revision.",
    })).toThrow("Only a validated");
    expect(store.getWorkspace(workspace.id, 11).status).toBe("needs_clarification");

    const edited = store.saveDraft({
      id: workspace.id,
      ownerId: 11,
      expectedVersion: 2,
      envelope: envelope("Clarified"),
    });
    const validated = store.recordValidation({
      id: workspace.id,
      ownerId: 11,
      expectedVersion: edited.version,
      ok: true,
      issues: [],
    });
    const authorized = store.authorizeWorkspace({
      id: workspace.id,
      ownerId: 11,
      expectedVersion: validated.version,
      confirmation: "I authorize this revision.",
    });
    expect(authorized.status).toBe("authorized");
    expect(authorized.authorizedAt).toBe(fixedTime);
    expect(() => store.applyWorkspace({
      id: workspace.id,
      ownerId: 11,
      expectedVersion: authorized.version,
    })).toThrow("apply adapter");
  });

  it("applies canonical changes and workspace state atomically", () => {
    db.exec("CREATE TABLE applied_specs (workspaceId TEXT PRIMARY KEY, personaName TEXT NOT NULL)");
    const workspace = store.createWorkspace({
      ownerId: 11,
      operation: "CREATE_PERSONA",
      envelope: envelope("Atomic Persona"),
    });
    const validated = store.recordValidation({
      id: workspace.id, ownerId: 11, expectedVersion: 1, ok: true, issues: [],
    });
    const authorized = store.authorizeWorkspace({
      id: workspace.id, ownerId: 11, expectedVersion: validated.version,
      confirmation: "I authorize this revision.",
    });

    expect(() => store.applyWorkspace({
      id: workspace.id,
      ownerId: 11,
      expectedVersion: authorized.version,
      applyCanonical: ({ db: tx, workspace: current }) => {
        tx.prepare("INSERT INTO applied_specs (workspaceId, personaName) VALUES (?, ?)")
          .run(current.id, current.workingEnvelope.spec.identity.name);
        throw new Error("Simulated canonical adapter failure");
      },
    })).toThrow("Simulated canonical adapter failure");

    expect(db.prepare("SELECT COUNT(*) AS count FROM applied_specs").get().count).toBe(0);
    expect(store.getWorkspace(workspace.id, 11).status).toBe("authorized");

    const applied = store.applyWorkspace({
      id: workspace.id,
      ownerId: 11,
      expectedVersion: authorized.version,
      applyCanonical: ({ db: tx, workspace: current }) => {
        tx.prepare("INSERT INTO applied_specs (workspaceId, personaName) VALUES (?, ?)")
          .run(current.id, current.workingEnvelope.spec.identity.name);
        return { personaName: current.workingEnvelope.spec.identity.name, personaId: 9001 };
      },
    });
    expect(applied.status).toBe("applied");
    expect(applied.personaId).toBe(9001);
    expect(applied.appliedAt).toBe(fixedTime);
    expect(db.prepare("SELECT personaName FROM applied_specs WHERE workspaceId = ?").get(workspace.id).personaName)
      .toBe("Atomic Persona");
    expect(store.getRevisions(workspace.id, 11).map((revision) => revision.kind))
      .toEqual(["created", "applied"]);
  });

  it("archives a workspace with an auditable lifecycle event", () => {
    const workspace = store.createWorkspace({
      ownerId: 11,
      operation: "CREATE_PERSONA",
      envelope: envelope(),
    });
    const archived = store.archiveWorkspace({
      id: workspace.id,
      ownerId: 11,
      expectedVersion: 1,
      reason: "User abandoned this draft.",
    });
    expect(archived.status).toBe("archived");
    expect(archived.archivedAt).toBe(fixedTime);
    expect(store.getEvents(workspace.id, 11).at(-1).detail.reason)
      .toBe("User abandoned this draft.");
    expect(() => store.saveDraft({
      id: workspace.id,
      ownerId: 11,
      expectedVersion: archived.version,
      envelope: envelope("Cannot edit"),
    })).toThrow("cannot be edited");
  });

  it("rehydrates drafts, revisions, and events after closing and reopening SQLite", () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "voxis-persona-v2-workspace-"));
    const filePath = path.join(tempDir, "workspaces.sqlite");
    db.close();
    db = new Database(filePath);
    store = createPersonaV2WorkspaceStore({
      db,
      clock: () => fixedTime,
      idFactory: () => "durable-workspace",
    });

    const created = store.createWorkspace({
      ownerId: 11,
      operation: "CREATE_PERSONA",
      envelope: envelope("Durable Persona"),
    });
    const saved = store.saveDraft({
      id: created.id,
      ownerId: 11,
      expectedVersion: 1,
      envelope: envelope("Durable Persona Revised", ["persistent"]),
    });
    const originalFingerprint = saved.baseFingerprint;
    expect(originalFingerprint).toBeNull();
    const withConversation = store.appendConversation({
      id: created.id,
      ownerId: 11,
      expectedVersion: saved.version,
      turns: [
        { role: "user", content: "Make the persona more persistent." },
        { role: "assistant", content: "I will preserve that as a proposed behavior change." },
      ],
    });
    expect(withConversation.workspace.version).toBe(3);
    expect(withConversation.conversation).toHaveLength(2);

    db.close();
    db = new Database(filePath);
    store = createPersonaV2WorkspaceStore({ db, clock: () => fixedTime });

    const reloaded = store.getWorkspace("durable-workspace", 11);
    expect(reloaded.version).toBe(3);
    expect(reloaded.workingEnvelope.spec.identity.name).toBe("Durable Persona Revised");
    expect(store.getRevisions("durable-workspace", 11)).toHaveLength(2);
    expect(store.getEvents("durable-workspace", 11)).toHaveLength(3);
    expect(store.getConversation("durable-workspace", 11).map((turn) => turn.role))
      .toEqual(["user", "assistant"]);
  });
});
