import { getAuthenticatedActor, resolveOwnedPersona } from "../gatekeeper/authorization.js";
import { personaV2WorkspaceStore } from "../db/db.js";
import {
  loadPersonaV2Contract,
  normalizePersonaV2Envelope,
} from "../services/personaV2Normalization.js";
import { buildPersonaV2EnvelopeFromLegacy } from "../services/personaV2LegacyAdapter.js";
import { applyPersonaV2Workspace } from "../services/personaV2PersistenceAdapter.js";

const contractPromise = loadPersonaV2Contract();

function actorFor(req, res) {
  const actor = getAuthenticatedActor(req);
  if (!actor) {
    res.status(401).json({ error: "Authentication required." });
    return null;
  }
  return actor;
}

function sendWorkspaceError(res, error) {
  if (error?.code === "WORKSPACE_NOT_FOUND") {
    return res.status(404).json({ error: "Persona V2 workspace not found." });
  }
  if (error?.code === "WORKSPACE_VERSION_CONFLICT") {
    return res.status(409).json({
      error: "Persona V2 workspace changed since it was loaded.",
      currentVersion: error.currentVersion,
    });
  }
  if (error?.code === "PERSONA_REVISION_CONFLICT") {
    return res.status(409).json({ error: String(error.message) });
  }
  if (error?.code === "PERSONA_NOT_FOUND") {
    return res.status(404).json({ error: "Persona not found." });
  }
  if (error?.code === "PERSONA_OWNER_MISMATCH") {
    return res.status(403).json({ error: "Only the workspace owner can apply this revision." });
  }
  return res.status(400).json({ error: String(error?.message || error) });
}

function normalizedOr422(res, input, contract, options = {}) {
  const result = normalizePersonaV2Envelope(input, contract, options);
  if (!result.ok) {
    res.status(422).json({
      error: "Persona V2 specification requires clarification or correction.",
      issues: result.issues,
    });
    return null;
  }
  return result.value;
}

export async function createPersonaV2WorkspaceHandler(req, res) {
  const actor = actorFor(req, res);
  if (!actor) return;

  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const contract = await contractPromise;
    let baseEnvelope = null;
    let personaId = null;

    if (body.operation === "MODIFY_PERSONA") {
      const persona = resolveOwnedPersona(req, res, body.personaId);
      if (!persona) return;
      personaId = persona.id;
      baseEnvelope = buildPersonaV2EnvelopeFromLegacy(persona, contract);
    } else if (body.operation !== "CREATE_PERSONA") {
      return res.status(400).json({ error: "operation must be CREATE_PERSONA or MODIFY_PERSONA." });
    }

    const input = {
      schemaVersion: body.schemaVersion === undefined ? 1 : body.schemaVersion,
      spec: body.spec === undefined ? {} : body.spec,
      provenance: body.provenance === undefined ? {} : body.provenance,
    };
    const envelope = normalizedOr422(res, input, contract, {
      baseEnvelope,
      operation: body.operation,
    });
    if (!envelope) return;

    const workspace = personaV2WorkspaceStore.createWorkspace({
      ownerId: actor.localUserId,
      actorId: actor.localUserId,
      operation: body.operation,
      personaId,
      baseRevision: null,
      baseEnvelope,
      envelope,
      note: "Workspace initialized from conversational specification input.",
    });
    return res.status(201).json({ workspace });
  } catch (error) {
    return sendWorkspaceError(res, error);
  }
}

export function listPersonaV2WorkspacesHandler(req, res) {
  const actor = actorFor(req, res);
  if (!actor) return;
  try {
    const status = typeof req.query?.status === "string" ? req.query.status : null;
    const limitValue = Number(req.query?.limit);
    const limit = Number.isInteger(limitValue) ? limitValue : 50;
    const workspaces = personaV2WorkspaceStore.listWorkspaces(actor.localUserId, { status, limit });
    return res.json({ workspaces });
  } catch (error) {
    return sendWorkspaceError(res, error);
  }
}


export function appendPersonaV2WorkspaceConversationHandler(req, res) {
  const actor = actorFor(req, res);
  if (!actor) return;
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const result = personaV2WorkspaceStore.appendConversation({
      id: String(req.params?.workspaceId || ""),
      ownerId: actor.localUserId,
      actorId: actor.localUserId,
      expectedVersion: Number(body.expectedVersion),
      turns: body.turns,
    });
    return res.json(result);
  } catch (error) {
    return sendWorkspaceError(res, error);
  }
}

export function getPersonaV2WorkspaceHandler(req, res) {
  const actor = actorFor(req, res);
  if (!actor) return;
  try {
    const id = String(req.params?.workspaceId || "");
    const workspace = personaV2WorkspaceStore.getWorkspace(id, actor.localUserId);
    return res.json({
      workspace,
      revisions: personaV2WorkspaceStore.getRevisions(id, actor.localUserId),
      events: personaV2WorkspaceStore.getEvents(id, actor.localUserId),
      conversation: personaV2WorkspaceStore.getConversation(id, actor.localUserId),
    });
  } catch (error) {
    return sendWorkspaceError(res, error);
  }
}

export async function savePersonaV2WorkspaceDraftHandler(req, res) {
  const actor = actorFor(req, res);
  if (!actor) return;
  try {
    const id = String(req.params?.workspaceId || "");
    const current = personaV2WorkspaceStore.getWorkspace(id, actor.localUserId);
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const contract = await contractPromise;
    const envelope = normalizedOr422(res, {
      schemaVersion: body.schemaVersion === undefined ? 1 : body.schemaVersion,
      personaId: current.workingEnvelope.personaId ?? null,
      revision: current.workingEnvelope.revision ?? null,
      spec: body.spec === undefined ? {} : body.spec,
      provenance: body.provenance === undefined ? {} : body.provenance,
    }, contract, {
      baseEnvelope: current.workingEnvelope,
      operation: current.operation,
    });
    if (!envelope) return;

    const workspace = personaV2WorkspaceStore.saveDraft({
      id,
      ownerId: actor.localUserId,
      actorId: actor.localUserId,
      expectedVersion: Number(body.expectedVersion),
      envelope,
      note: String(body.note || "").slice(0, 500),
    });
    return res.json({ workspace });
  } catch (error) {
    return sendWorkspaceError(res, error);
  }
}

export async function validatePersonaV2WorkspaceHandler(req, res) {
  const actor = actorFor(req, res);
  if (!actor) return;
  try {
    const id = String(req.params?.workspaceId || "");
    const current = personaV2WorkspaceStore.getWorkspace(id, actor.localUserId);
    const contract = await contractPromise;
    const result = normalizePersonaV2Envelope(current.workingEnvelope, contract, {
      operation: current.operation,
    });
    const workspace = personaV2WorkspaceStore.recordValidation({
      id,
      ownerId: actor.localUserId,
      actorId: actor.localUserId,
      expectedVersion: current.version,
      ok: result.ok,
      issues: result.issues,
    });
    return res.status(result.ok ? 200 : 422).json({
      workspace,
      valid: result.ok,
      issues: result.issues,
    });
  } catch (error) {
    return sendWorkspaceError(res, error);
  }
}

export function authorizePersonaV2WorkspaceHandler(req, res) {
  const actor = actorFor(req, res);
  if (!actor) return;
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const workspace = personaV2WorkspaceStore.authorizeWorkspace({
      id: String(req.params?.workspaceId || ""),
      ownerId: actor.localUserId,
      actorId: actor.localUserId,
      expectedVersion: Number(body.expectedVersion),
      confirmation: body.confirmation,
    });
    return res.json({ workspace });
  } catch (error) {
    return sendWorkspaceError(res, error);
  }
}


export async function applyPersonaV2WorkspaceHandler(req, res) {
  const actor = actorFor(req, res);
  if (!actor) return;
  try {
    const id = String(req.params?.workspaceId || "");
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const contract = await contractPromise;
    const workspace = personaV2WorkspaceStore.applyWorkspace({
      id,
      ownerId: actor.localUserId,
      actorId: actor.localUserId,
      expectedVersion: Number(body.expectedVersion),
      applyCanonical: ({ db, workspace: current, actorId }) =>
        applyPersonaV2Workspace({ db, workspace: current, actorId, contract }),
    });
    const events = personaV2WorkspaceStore.getEvents(id, actor.localUserId);
    const appliedEvent = [...events].reverse().find((event) => event.eventType === "workspace.applied");
    return res.json({ workspace, result: appliedEvent?.detail?.adapterResult ?? null });
  } catch (error) {
    return sendWorkspaceError(res, error);
  }
}

export function archivePersonaV2WorkspaceHandler(req, res) {
  const actor = actorFor(req, res);
  if (!actor) return;
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const workspace = personaV2WorkspaceStore.archiveWorkspace({
      id: String(req.params?.workspaceId || ""),
      ownerId: actor.localUserId,
      actorId: actor.localUserId,
      expectedVersion: Number(body.expectedVersion),
      reason: String(body.reason || "").slice(0, 500),
    });
    return res.json({ workspace });
  } catch (error) {
    return sendWorkspaceError(res, error);
  }
}
