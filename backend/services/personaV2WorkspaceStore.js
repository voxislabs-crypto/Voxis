import { createHash, randomUUID } from "node:crypto";

const EDITABLE_STATUSES = new Set(["draft", "needs_clarification", "validated"]);

function assertOwnerId(ownerId) {
  const value = Number(ownerId);
  if (!Number.isInteger(value) || value <= 0) throw new TypeError("A valid local owner id is required.");
  return value;
}

function assertExpectedVersion(value) {
  if (!Number.isInteger(value) || value < 1) throw new TypeError("A positive expected workspace version is required.");
  return value;
}

function assertEnvelope(envelope, label = "Persona V2 envelope") {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    throw new TypeError(`${label} must be an object.`);
  }
  if (envelope.schemaVersion !== 1 || !envelope.spec || typeof envelope.spec !== "object" || Array.isArray(envelope.spec)) {
    throw new TypeError(`${label} must be a normalized schema v1 envelope.`);
  }
  if (!envelope.provenance || typeof envelope.provenance !== "object" || Array.isArray(envelope.provenance)) {
    throw new TypeError(`${label} must include provenance.`);
  }
}

function parseJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function mapWorkspace(row) {
  if (!row) return null;
  return {
    id: row.id,
    ownerId: row.ownerId,
    operation: row.operation,
    personaId: row.personaId,
    baseRevision: row.baseRevision,
    baseFingerprint: row.baseFingerprint,
    schemaVersion: row.schemaVersion,
    status: row.status,
    version: row.version,
    baseEnvelope: parseJson(row.baseEnvelope, null),
    workingEnvelope: parseJson(row.workingEnvelope, null),
    validationIssues: parseJson(row.validationIssues, []),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    authorizedAt: row.authorizedAt,
    appliedAt: row.appliedAt,
    archivedAt: row.archivedAt,
  };
}

function mapRevision(row) {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    sequence: row.sequence,
    kind: row.kind,
    schemaVersion: row.schemaVersion,
    envelope: parseJson(row.envelope, null),
    actorId: row.actorId,
    note: row.note,
    createdAt: row.createdAt,
  };
}

function mapEvent(row) {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    eventType: row.eventType,
    fromStatus: row.fromStatus,
    toStatus: row.toStatus,
    actorId: row.actorId,
    detail: parseJson(row.detail, {}),
    createdAt: row.createdAt,
  };
}

export function ensurePersonaV2WorkspaceSchema(db) {
  if (!db || typeof db.exec !== "function") throw new TypeError("A better-sqlite3 compatible database is required.");
  db.exec(`
    CREATE TABLE IF NOT EXISTS persona_v2_workspaces (
      id TEXT PRIMARY KEY,
      ownerId INTEGER NOT NULL,
      operation TEXT NOT NULL CHECK (operation IN ('CREATE_PERSONA', 'MODIFY_PERSONA')),
      personaId INTEGER,
      baseRevision INTEGER,
      baseFingerprint TEXT,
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
        (
          operation = 'CREATE_PERSONA'
          AND baseEnvelope IS NULL
          AND (personaId IS NULL OR status IN ('applied', 'archived'))
        )
        OR
        (operation = 'MODIFY_PERSONA' AND personaId IS NOT NULL AND baseEnvelope IS NOT NULL)
      )
    );

    CREATE INDEX IF NOT EXISTS idx_persona_v2_workspaces_owner_updated
      ON persona_v2_workspaces(ownerId, updatedAt DESC);
    CREATE INDEX IF NOT EXISTS idx_persona_v2_workspaces_persona
      ON persona_v2_workspaces(ownerId, personaId, updatedAt DESC);

    CREATE TABLE IF NOT EXISTS persona_v2_workspace_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspaceId TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('created', 'draft_saved', 'applied')),
      schemaVersion INTEGER NOT NULL CHECK (schemaVersion = 1),
      envelope TEXT NOT NULL,
      actorId INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      UNIQUE(workspaceId, sequence),
      FOREIGN KEY (workspaceId) REFERENCES persona_v2_workspaces(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_persona_v2_workspace_revisions
      ON persona_v2_workspace_revisions(workspaceId, sequence DESC);

    CREATE TABLE IF NOT EXISTS persona_v2_workspace_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspaceId TEXT NOT NULL,
      eventType TEXT NOT NULL,
      fromStatus TEXT,
      toStatus TEXT NOT NULL,
      actorId INTEGER NOT NULL,
      detail TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL,
      FOREIGN KEY (workspaceId) REFERENCES persona_v2_workspaces(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_persona_v2_workspace_events
      ON persona_v2_workspace_events(workspaceId, id ASC);

    CREATE TABLE IF NOT EXISTS persona_v2_workspace_conversation (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspaceId TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      actorId INTEGER NOT NULL,
      createdAt TEXT NOT NULL,
      UNIQUE(workspaceId, sequence),
      FOREIGN KEY (workspaceId) REFERENCES persona_v2_workspaces(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_persona_v2_workspace_conversation
      ON persona_v2_workspace_conversation(workspaceId, sequence ASC);
  `);

  // Upgrade databases created before baseFingerprint was added to the workspace
  // contract. CREATE TABLE IF NOT EXISTS does not evolve an existing table.
  const workspaceColumns = db.prepare("PRAGMA table_info(persona_v2_workspaces)").all();
  if (!workspaceColumns.some((column) => column.name === "baseFingerprint")) {
    db.exec("ALTER TABLE persona_v2_workspaces ADD COLUMN baseFingerprint TEXT");
  }

  // Older deployments constrained CREATE_PERSONA workspaces to personaId IS
  // NULL forever. That conflicts with the apply transaction, which records the
  // newly created persona id when the workspace reaches applied/archived.
  // Rebuild the table in place so the live schema matches the current lifecycle
  // contract without discarding workspace history or dependent child rows.
  const workspaceSql = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'persona_v2_workspaces'",
  ).get()?.sql || "";
  const hasLegacyCreateConstraint =
    /operation\s*=\s*'CREATE_PERSONA'\s+AND\s+personaId\s+IS\s+NULL\s+AND\s+baseEnvelope\s+IS\s+NULL/i
      .test(workspaceSql);

  if (hasLegacyCreateConstraint) {
    if (db.inTransaction) {
      throw new Error("Persona V2 workspace schema migration must run outside a transaction.");
    }

    const preservedObjects = db.prepare(
      "SELECT type, sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL",
    ).all("persona_v2_workspaces");
    const foreignKeysWereEnabled = Boolean(
      db.prepare("PRAGMA foreign_keys").get()?.foreign_keys,
    );

    if (foreignKeysWereEnabled) db.pragma("foreign_keys = OFF");
    try {
      const migrate = db.transaction(() => {
        db.exec(`
          CREATE TABLE persona_v2_workspaces__new (
            id TEXT PRIMARY KEY,
            ownerId INTEGER NOT NULL,
            operation TEXT NOT NULL CHECK (operation IN ('CREATE_PERSONA', 'MODIFY_PERSONA')),
            personaId INTEGER,
            baseRevision INTEGER,
            baseFingerprint TEXT,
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
              (
                operation = 'CREATE_PERSONA'
                AND baseEnvelope IS NULL
                AND (personaId IS NULL OR status IN ('applied', 'archived'))
              )
              OR
              (operation = 'MODIFY_PERSONA' AND personaId IS NOT NULL AND baseEnvelope IS NOT NULL)
            )
          );

          INSERT INTO persona_v2_workspaces__new (
            id, ownerId, operation, personaId, baseRevision, baseFingerprint,
            schemaVersion, status, version, baseEnvelope, workingEnvelope,
            validationIssues, createdAt, updatedAt, authorizedAt, appliedAt, archivedAt
          )
          SELECT
            id, ownerId, operation, personaId, baseRevision, baseFingerprint,
            schemaVersion, status, version, baseEnvelope, workingEnvelope,
            validationIssues, createdAt, updatedAt, authorizedAt, appliedAt, archivedAt
          FROM persona_v2_workspaces;

          DROP TABLE persona_v2_workspaces;
          ALTER TABLE persona_v2_workspaces__new RENAME TO persona_v2_workspaces;
        `);

        for (const object of preservedObjects) db.exec(object.sql);
      });
      migrate();
    } finally {
      if (foreignKeysWereEnabled) db.pragma("foreign_keys = ON");
    }

    const violations = db.pragma("foreign_key_check");
    if (violations.length) {
      throw new Error(`Persona V2 workspace migration produced foreign-key violations: ${JSON.stringify(violations)}`);
    }
  }
}

export function createPersonaV2WorkspaceStore({ db, clock = () => new Date().toISOString(), idFactory = randomUUID }) {
  ensurePersonaV2WorkspaceSchema(db);

  const getOwnedRow = db.prepare("SELECT * FROM persona_v2_workspaces WHERE id = ? AND ownerId = ?");
  const insertRevision = db.prepare(`
    INSERT INTO persona_v2_workspace_revisions
      (workspaceId, sequence, kind, schemaVersion, envelope, actorId, note, createdAt)
    VALUES (?, ?, ?, 1, ?, ?, ?, ?)
  `);
  const insertEvent = db.prepare(`
    INSERT INTO persona_v2_workspace_events
      (workspaceId, eventType, fromStatus, toStatus, actorId, detail, createdAt)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  function appendRevision(workspaceId, kind, envelope, actorId, note, createdAt) {
    const row = db.prepare("SELECT COALESCE(MAX(sequence), 0) AS sequence FROM persona_v2_workspace_revisions WHERE workspaceId = ?").get(workspaceId);
    const sequence = row.sequence + 1;
    insertRevision.run(workspaceId, sequence, kind, JSON.stringify(envelope), actorId, note || "", createdAt);
    return sequence;
  }

  function appendEvent(workspaceId, eventType, fromStatus, toStatus, actorId, detail, createdAt) {
    insertEvent.run(workspaceId, eventType, fromStatus, toStatus, actorId, JSON.stringify(detail || {}), createdAt);
  }

  function requireOwned(id, ownerId) {
    const row = getOwnedRow.get(String(id), assertOwnerId(ownerId));
    if (!row) {
      const error = new Error("Persona V2 workspace not found.");
      error.code = "WORKSPACE_NOT_FOUND";
      throw error;
    }
    return row;
  }

  function requireVersion(row, expectedVersion) {
    if (row.version !== assertExpectedVersion(expectedVersion)) {
      const error = new Error("Persona V2 workspace version conflict.");
      error.code = "WORKSPACE_VERSION_CONFLICT";
      error.currentVersion = row.version;
      throw error;
    }
  }

  function createWorkspace({ ownerId, actorId = ownerId, operation, personaId = null, baseRevision = null, baseEnvelope = null, envelope, note = "" }) {
    const owner = assertOwnerId(ownerId);
    const actor = assertOwnerId(actorId);
    if (!["CREATE_PERSONA", "MODIFY_PERSONA"].includes(operation)) throw new TypeError("Unsupported Persona V2 operation.");
    assertEnvelope(envelope);
    if (operation === "CREATE_PERSONA") {
      if (personaId !== null || baseEnvelope !== null || baseRevision !== null) throw new TypeError("CREATE_PERSONA cannot have an active persona, base revision, or base envelope.");
    } else {
      if (!Number.isInteger(Number(personaId)) || Number(personaId) <= 0) throw new TypeError("MODIFY_PERSONA requires a valid persona id.");
      assertEnvelope(baseEnvelope, "Base persona envelope");
      if (baseRevision !== null && (!Number.isInteger(Number(baseRevision)) || Number(baseRevision) < 1)) {
        throw new TypeError("Base revision must be a positive integer when supplied.");
      }
    }

    const id = String(idFactory());
    const now = clock();
    const baseJson = baseEnvelope === null ? null : JSON.stringify(baseEnvelope);
    const baseFingerprint = baseEnvelope === null
      ? null
      : createHash("sha256").update(baseJson).digest("hex");
    const envelopeJson = JSON.stringify(envelope);
    const insert = db.prepare(`
      INSERT INTO persona_v2_workspaces
        (id, ownerId, operation, personaId, baseRevision, baseFingerprint, schemaVersion, status, version,
         baseEnvelope, workingEnvelope, validationIssues, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, 1, 'draft', 1, ?, ?, '[]', ?, ?)
    `);
    const transaction = db.transaction(() => {
      insert.run(id, owner, operation, personaId, baseRevision, baseFingerprint, baseJson, envelopeJson, now, now);
      appendRevision(id, "created", envelope, actor, note, now);
      appendEvent(id, "workspace.created", null, "draft", actor, { operation, personaId, baseRevision }, now);
    });
    transaction();
    return getWorkspace(id, owner);
  }

  function getWorkspace(id, ownerId) {
    return mapWorkspace(requireOwned(id, ownerId));
  }

  function listWorkspaces(ownerId, { status = null, limit = 50 } = {}) {
    const owner = assertOwnerId(ownerId);
    const safeLimit = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 50));
    const rows = status
      ? db.prepare("SELECT * FROM persona_v2_workspaces WHERE ownerId = ? AND status = ? ORDER BY updatedAt DESC LIMIT ?").all(owner, status, safeLimit)
      : db.prepare("SELECT * FROM persona_v2_workspaces WHERE ownerId = ? ORDER BY updatedAt DESC LIMIT ?").all(owner, safeLimit);
    return rows.map(mapWorkspace);
  }

  function saveDraft({ id, ownerId, actorId = ownerId, expectedVersion, envelope, note = "" }) {
    const owner = assertOwnerId(ownerId);
    const actor = assertOwnerId(actorId);
    assertEnvelope(envelope);
    const now = clock();
    const transaction = db.transaction(() => {
      const row = requireOwned(id, owner);
      requireVersion(row, expectedVersion);
      if (!EDITABLE_STATUSES.has(row.status)) throw new Error(`Workspace cannot be edited from status '${row.status}'.`);
      const nextVersion = row.version + 1;
      const update = db.prepare(`
        UPDATE persona_v2_workspaces
        SET workingEnvelope = ?, validationIssues = '[]', status = 'draft',
            version = ?, updatedAt = ?
        WHERE id = ? AND ownerId = ? AND version = ?
      `);
      const result = update.run(JSON.stringify(envelope), nextVersion, now, String(id), owner, row.version);
      if (result.changes !== 1) {
        const error = new Error("Persona V2 workspace version conflict.");
        error.code = "WORKSPACE_VERSION_CONFLICT";
        throw error;
      }
      appendRevision(String(id), "draft_saved", envelope, actor, note, now);
      appendEvent(String(id), "workspace.draft_saved", row.status, "draft", actor, { version: nextVersion }, now);
    });
    transaction();
    return getWorkspace(id, owner);
  }

  function recordValidation({ id, ownerId, actorId = ownerId, expectedVersion, ok, issues = [] }) {
    const owner = assertOwnerId(ownerId);
    const actor = assertOwnerId(actorId);
    if (typeof ok !== "boolean" || !Array.isArray(issues)) throw new TypeError("Validation result must include a boolean ok and an issues array.");
    const now = clock();
    const nextStatus = ok ? "validated" : "needs_clarification";
    const transaction = db.transaction(() => {
      const row = requireOwned(id, owner);
      requireVersion(row, expectedVersion);
      if (!EDITABLE_STATUSES.has(row.status)) throw new Error(`Workspace cannot be validated from status '${row.status}'.`);
      if (ok && issues.length) throw new TypeError("A successful validation cannot contain issues.");
      const result = db.prepare(`
        UPDATE persona_v2_workspaces
        SET status = ?, validationIssues = ?, version = version + 1, updatedAt = ?
        WHERE id = ? AND ownerId = ? AND version = ?
      `).run(nextStatus, JSON.stringify(issues), now, String(id), owner, row.version);
      if (result.changes !== 1) {
        const error = new Error("Persona V2 workspace version conflict.");
        error.code = "WORKSPACE_VERSION_CONFLICT";
        throw error;
      }
      appendEvent(String(id), ok ? "workspace.validated" : "workspace.validation_failed", row.status, nextStatus, actor, { issueCount: issues.length }, now);
    });
    transaction();
    return getWorkspace(id, owner);
  }

  function authorizeWorkspace({ id, ownerId, actorId = ownerId, expectedVersion, confirmation }) {
    const owner = assertOwnerId(ownerId);
    const actor = assertOwnerId(actorId);
    if (typeof confirmation !== "string" || confirmation.trim().length < 8) {
      throw new TypeError("Explicit authorization confirmation text is required.");
    }
    const now = clock();
    const transaction = db.transaction(() => {
      const row = requireOwned(id, owner);
      requireVersion(row, expectedVersion);
      if (row.status !== "validated") throw new Error("Only a validated workspace can be authorized.");
      const result = db.prepare(`
        UPDATE persona_v2_workspaces
        SET status = 'authorized', authorizedAt = ?, version = version + 1, updatedAt = ?
        WHERE id = ? AND ownerId = ? AND version = ? AND status = 'validated'
      `).run(now, now, String(id), owner, row.version);
      if (result.changes !== 1) {
        const error = new Error("Persona V2 workspace version conflict.");
        error.code = "WORKSPACE_VERSION_CONFLICT";
        throw error;
      }
      appendEvent(String(id), "workspace.authorized", row.status, "authorized", actor, {
        confirmationRecorded: true,
        confirmationLength: confirmation.trim().length,
      }, now);
    });
    transaction();
    return getWorkspace(id, owner);
  }

  function applyWorkspace({ id, ownerId, actorId = ownerId, expectedVersion, applyCanonical }) {
    const owner = assertOwnerId(ownerId);
    const actor = assertOwnerId(actorId);
    if (typeof applyCanonical !== "function") throw new TypeError("An explicit canonical apply adapter is required.");
    const now = clock();
    const transaction = db.transaction(() => {
      const row = requireOwned(id, owner);
      requireVersion(row, expectedVersion);
      if (row.status !== "authorized") throw new Error("Only an explicitly authorized workspace can be applied.");
      const workspace = mapWorkspace(row);
      // The adapter must be synchronous and use this same transaction/database.
      // This keeps canonical persistence and workspace lifecycle atomic.
      const adapterResult = applyCanonical({ db, workspace, actorId: actor });
      if (adapterResult && typeof adapterResult.then === "function") {
        throw new TypeError("The canonical apply adapter must be synchronous and transaction-safe.");
      }
      const result = db.prepare(`
        UPDATE persona_v2_workspaces
        SET status = 'applied', personaId = COALESCE(?, personaId),
            appliedAt = ?, version = version + 1, updatedAt = ?
        WHERE id = ? AND ownerId = ? AND version = ? AND status = 'authorized'
      `).run(
        Number.isInteger(Number(adapterResult?.personaId)) && Number(adapterResult?.personaId) > 0
          ? Number(adapterResult.personaId)
          : null,
        now,
        now,
        String(id),
        owner,
        row.version,
      );
      if (result.changes !== 1) {
        const error = new Error("Persona V2 workspace version conflict.");
        error.code = "WORKSPACE_VERSION_CONFLICT";
        throw error;
      }
      appendRevision(String(id), "applied", workspace.workingEnvelope, actor, "Canonical specification applied.", now);
      appendEvent(String(id), "workspace.applied", row.status, "applied", actor, { adapterResult: adapterResult ?? null }, now);
    });
    transaction();
    return getWorkspace(id, owner);
  }

  function archiveWorkspace({ id, ownerId, actorId = ownerId, expectedVersion, reason = "" }) {
    const owner = assertOwnerId(ownerId);
    const actor = assertOwnerId(actorId);
    const now = clock();
    const transaction = db.transaction(() => {
      const row = requireOwned(id, owner);
      requireVersion(row, expectedVersion);
      if (row.status === "archived") return;
      if (!["draft", "needs_clarification", "validated", "authorized", "applied"].includes(row.status)) {
        throw new Error(`Workspace cannot be archived from status '${row.status}'.`);
      }
      db.prepare(`
        UPDATE persona_v2_workspaces
        SET status = 'archived', archivedAt = ?, version = version + 1, updatedAt = ?
        WHERE id = ? AND ownerId = ? AND version = ?
      `).run(now, now, String(id), owner, row.version);
      appendEvent(String(id), "workspace.archived", row.status, "archived", actor, { reason }, now);
    });
    transaction();
    return getWorkspace(id, owner);
  }

  function getRevisions(id, ownerId) {
    requireOwned(id, ownerId);
    return db.prepare("SELECT r.* FROM persona_v2_workspace_revisions r JOIN persona_v2_workspaces w ON w.id = r.workspaceId WHERE r.workspaceId = ? AND w.ownerId = ? ORDER BY r.sequence ASC")
      .all(String(id), assertOwnerId(ownerId)).map(mapRevision);
  }

  function getEvents(id, ownerId) {
    requireOwned(id, ownerId);
    return db.prepare("SELECT e.* FROM persona_v2_workspace_events e JOIN persona_v2_workspaces w ON w.id = e.workspaceId WHERE e.workspaceId = ? AND w.ownerId = ? ORDER BY e.id ASC")
      .all(String(id), assertOwnerId(ownerId)).map(mapEvent);
  }

  function appendConversation({ id, ownerId, actorId = ownerId, expectedVersion, turns }) {
    const owner = assertOwnerId(ownerId);
    const actor = assertOwnerId(actorId);
    if (!Array.isArray(turns) || turns.length < 1 || turns.length > 20) {
      throw new TypeError("Conversation append requires between 1 and 20 turns.");
    }
    const normalizedTurns = turns.map((turn) => {
      if (!turn || !["user", "assistant"].includes(turn.role)) {
        throw new TypeError("Conversation turns must have role user or assistant.");
      }
      if (typeof turn.content !== "string" || !turn.content.trim() || turn.content.length > 4000) {
        throw new TypeError("Each conversation turn must contain 1 to 4000 characters.");
      }
      return { role: turn.role, content: turn.content.trim() };
    });
    const totalChars = normalizedTurns.reduce((sum, turn) => sum + turn.content.length, 0);
    if (totalChars > 20000) throw new TypeError("Conversation append cannot exceed 20000 total characters.");

    const now = clock();
    const transaction = db.transaction(() => {
      const row = requireOwned(id, owner);
      requireVersion(row, expectedVersion);
      if (row.status === "applied" || row.status === "archived") {
        throw new Error("Conversation cannot be appended to an applied or archived workspace.");
      }
      const current = db.prepare(
        "SELECT COALESCE(MAX(sequence), 0) AS sequence FROM persona_v2_workspace_conversation WHERE workspaceId = ?",
      ).get(String(id)).sequence;
      const insert = db.prepare(`
        INSERT INTO persona_v2_workspace_conversation
          (workspaceId, sequence, role, content, actorId, createdAt)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      normalizedTurns.forEach((turn, index) => {
        insert.run(String(id), current + index + 1, turn.role, turn.content, actor, now);
      });
      const nextVersion = row.version + 1;
      const updated = db.prepare(`
        UPDATE persona_v2_workspaces
        SET version = ?, updatedAt = ?
        WHERE id = ? AND ownerId = ? AND version = ?
      `).run(nextVersion, now, String(id), owner, row.version);
      if (updated.changes !== 1) {
        const error = new Error("Persona V2 workspace version conflict.");
        error.code = "WORKSPACE_VERSION_CONFLICT";
        throw error;
      }
      appendEvent(String(id), "workspace.conversation_appended", row.status, row.status, actor, {
        turnCount: normalizedTurns.length,
        totalCharacters: totalChars,
        version: nextVersion,
      }, now);
    });
    transaction();
    return {
      workspace: getWorkspace(id, owner),
      conversation: getConversation(id, owner),
    };
  }

  function getConversation(id, ownerId) {
    requireOwned(id, ownerId);
    return db.prepare(`
      SELECT c.* FROM persona_v2_workspace_conversation c
      JOIN persona_v2_workspaces w ON w.id = c.workspaceId
      WHERE c.workspaceId = ? AND w.ownerId = ?
      ORDER BY c.sequence ASC
    `).all(String(id), assertOwnerId(ownerId)).map((row) => ({
      id: row.id,
      workspaceId: row.workspaceId,
      sequence: row.sequence,
      role: row.role,
      content: row.content,
      actorId: row.actorId,
      createdAt: row.createdAt,
    }));
  }

  return {
    createWorkspace,
    getWorkspace,
    listWorkspaces,
    saveDraft,
    recordValidation,
    authorizeWorkspace,
    applyWorkspace,
    archiveWorkspace,
    getRevisions,
    getEvents,
    appendConversation,
    getConversation,
  };
}
