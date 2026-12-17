# Persona V2 Workspace Lifecycle

Status: Backend workspace API, persistence boundary, AI Guide proposal staging/apply integration, cross-session recovery UI, workspace review, and structured draft editing implemented; browser-level acceptance remains pending.

## Purpose

A construction workspace is a durable, owner-scoped staging area for one CREATE_PERSONA or MODIFY_PERSONA operation. It is not the active persona and is not used by ordinary runtime turns.

Each operation receives an independent workspace. Both operations use the same canonical schema v1 envelope and the same persistence/lifecycle service.

## Durable records

The backend provisions four tables through db.js using CREATE TABLE IF NOT EXISTS:

- persona_v2_workspaces: current working envelope, base snapshot, owner, operation, status, optimistic version, validation issues, and lifecycle timestamps.
- persona_v2_workspace_revisions: append-only specification snapshots for creation, draft saves, and successful application.
- persona_v2_workspace_events: append-only lifecycle/audit events.
- persona_v2_workspace_conversation: bounded, append-only user/assistant turns associated with a staged construction workspace.

Workspace reads, revision reads, event reads, conversation reads, and list operations are owner-scoped. The workspace ID is not treated as an authorization token.

## Lifecycle

~~~text
CREATE / MODIFY
      |
      v
    DRAFT <----------------------+
      |                          |
      v                          |
  VALIDATION                     |
   /      \\                      |
valid      needs_clarification --+
  |
  v
VALIDATED
  |
  | explicit owner confirmation
  v
AUTHORIZED
  |
  | synchronous canonical adapter
  | inside the same SQLite transaction
  v
 APPLIED
  |
  v
 ARCHIVED (optional)
~~~

A draft can also be archived before validation. An applied workspace may be archived for lifecycle housekeeping. Applied workspaces cannot be edited.

## Concurrency and conflict protection

- Every workspace mutation requires the caller's expected version.
- A stale version returns a conflict; it never silently overwrites a newer draft.
- MODIFY workspaces retain the original normalized base envelope and a SHA-256 fingerprint.
- Immediately before applying a modification, the persistence adapter reloads the owner-scoped active persona and recomputes its canonical fingerprint.
- If the active persona changed after the workspace was opened, application fails with a conflict and the SQLite transaction rolls back.
- CREATE workspaces do not have an active persona base snapshot.

## Authorization and apply

The HTTP layer derives the local owner ID from the authenticated Voxis actor. MODIFY workspace creation first calls the existing resolveOwnedPersona gate. All later workspace operations query by both workspace ID and owner ID.

Validation must succeed before authorization. Authorization requires explicit confirmation text from the owner; the text itself is not stored, only the fact and length of the confirmation. Apply is a separate authenticated operation and cannot run from draft, failed-validation, or merely validated state.

The canonical adapter is synchronous by design so the active persona write, workspace status transition, application revision, and audit event share one SQLite transaction. Adapter failure rolls all of them back.

## Canonical read/write boundary

The legacy read adapter maps authored persona fields into PersonaSpec v1 and labels their provenance imported with unknown confidence. It does not pretend legacy rows contain field-level authorship history.

The persistence adapter writes only authored v1 columns. It deliberately preserves existing:

- mutable mood state and emotion drift;
- provider configuration and API credentials;
- generated systemPrompt;
- voice clone metadata and filesystem paths;
- prosody templates and voice-sample analysis;
- voiceTags and vocalMannerisms.

The behavior.values field maps to the legacy SQL coreValues column. Existing voice-profile properties owned outside the portable spec are merged from the current row rather than overwritten by a stale workspace snapshot. The portable normalizer rejects credentials, local paths, and derived voice artifacts even where provider extension fields are otherwise permitted.

## HTTP surface

Client path: /api/persona-v2. The Vite /api proxy strips that prefix and forwards to the backend /persona-v2 mount. Every route requires the existing requireAuth middleware.

| Method | Path | Purpose |
|---|---|---|
| POST | /workspaces | Start CREATE or MODIFY workspace |
| GET | /workspaces | List caller-owned workspaces |
| GET | /workspaces/:workspaceId | Load workspace, revisions, events, and conversation |
| POST | /workspaces/:workspaceId/conversation | Append bounded user/assistant turns |
| PUT | /workspaces/:workspaceId/draft | Save a normalized partial edit |
| POST | /workspaces/:workspaceId/validate | Validate current working envelope |
| POST | /workspaces/:workspaceId/authorize | Record explicit owner authorization |
| POST | /workspaces/:workspaceId/apply | Apply through the canonical persistence adapter |
| POST | /workspaces/:workspaceId/archive | Archive a workspace |

The API is available as a backend operation interface. The AI Guide emits canonical PersonaSpec v1 proposals and stages a workspace plus bounded conversation turns before confirmation. Confirmation authorizes and applies the already-validated workspace. The cross-session resume banner restores the latest recoverable workspace and conversation. The review panel exposes the complete working specification, provenance, original baseline, revisions, lifecycle events, and validation issues. Structured editing supports existing authored fields, nested objects, scalar values, string lists, and JSON arrays. Saving writes only to the owner-scoped workspace draft endpoint, preserves the current provenance map, and reruns server-side validation. A saved draft is not authorized or applied by this operation. Adding new schema properties and browser-level end-to-end acceptance remain separate follow-up work.

## Verification

Focused isolated-SQLite coverage verifies:

- CREATE and MODIFY workspace separation;
- cross-session draft/revision/event/conversation hydration after closing and reopening SQLite;
- owner-scoped access;
- optimistic version conflicts;
- validation and authorization gates;
- atomic apply and rollback on adapter failure;
- base-fingerprint conflict detection when a persona changes outside the workspace;
- values to coreValues mapping;
- preservation of runtime, provider, generated, clone, prosody, voice-sample, and legacy-owned fields;
- new persona creation with the authenticated owner ID.

No existing persona row is used as a test fixture. Tests use in-memory or temporary SQLite databases. The active local SQLite database has the three workspace tables provisioned and empty; no workspace, revision, or event rows were created there.
