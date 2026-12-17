import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadPersonaV2Contract, normalizePersonaV2Envelope } from "../services/personaV2Normalization.js";

const mocks = vi.hoisted(() => ({
  store: {
    createWorkspace: vi.fn(),
    getWorkspace: vi.fn(),
    listWorkspaces: vi.fn(),
    saveDraft: vi.fn(),
    recordValidation: vi.fn(),
    authorizeWorkspace: vi.fn(),
    applyWorkspace: vi.fn(),
    archiveWorkspace: vi.fn(),
    getRevisions: vi.fn(),
    getEvents: vi.fn(),
    appendConversation: vi.fn(),
    getConversation: vi.fn(),
  },
  getAuthenticatedActor: vi.fn(),
  resolveOwnedPersona: vi.fn(),
  buildPersonaV2EnvelopeFromLegacy: vi.fn(),
  applyPersonaV2Workspace: vi.fn(),
}));

vi.mock("../db/db.js", () => ({ personaV2WorkspaceStore: mocks.store }));
vi.mock("../gatekeeper/authorization.js", () => ({
  getAuthenticatedActor: mocks.getAuthenticatedActor,
  resolveOwnedPersona: mocks.resolveOwnedPersona,
}));
vi.mock("../services/personaV2LegacyAdapter.js", () => ({
  buildPersonaV2EnvelopeFromLegacy: mocks.buildPersonaV2EnvelopeFromLegacy,
}));
vi.mock("../services/personaV2PersistenceAdapter.js", () => ({
  applyPersonaV2Workspace: mocks.applyPersonaV2Workspace,
}));

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

const savedWorkspace = {
  id: "workspace-1",
  ownerId: 42,
  operation: "CREATE_PERSONA",
  personaId: null,
  status: "draft",
  version: 1,
  workingEnvelope: {
    schemaVersion: 1,
    personaId: null,
    revision: null,
    spec: { identity: { name: "New Persona", description: "A fixture." } },
    provenance: {},
  },
};

describe("Persona V2 workspace HTTP controller", () => {
  beforeEach(() => {
    vi.resetModules();
    for (const fn of Object.values(mocks.store)) fn.mockReset();
    mocks.getAuthenticatedActor.mockReset();
    mocks.resolveOwnedPersona.mockReset();
    mocks.buildPersonaV2EnvelopeFromLegacy.mockReset();
    mocks.applyPersonaV2Workspace.mockReset();
    mocks.applyPersonaV2Workspace.mockReturnValue({ operation: "CREATE_PERSONA", personaId: 77 });
    mocks.getAuthenticatedActor.mockReturnValue({ localUserId: 42, clerkUserId: "clerk-42" });
  });

  it("creates a normalized CREATE_PERSONA workspace for the authenticated owner", async () => {
    mocks.store.createWorkspace.mockReturnValue(savedWorkspace);
    const { createPersonaV2WorkspaceHandler } = await import("../controllers/personaV2WorkspaceController.js");
    const res = response();

    await createPersonaV2WorkspaceHandler({
      body: {
        operation: "CREATE_PERSONA",
        spec: { identity: { name: "New Persona", description: "A fixture." } },
      },
    }, res);

    expect(res.statusCode).toBe(201);
    expect(res.body.workspace).toEqual(savedWorkspace);
    expect(mocks.store.createWorkspace).toHaveBeenCalledWith(expect.objectContaining({
      ownerId: 42,
      actorId: 42,
      operation: "CREATE_PERSONA",
      personaId: null,
      baseEnvelope: null,
    }));
    expect(mocks.store.createWorkspace.mock.calls[0][0].envelope.spec.identity.name).toBe("New Persona");
  });

  it("builds MODIFY_PERSONA drafts from the owner-authorized current persona snapshot", async () => {
    const persona = { id: 501, name: "Joker", description: "Existing." };
    const contract = await loadPersonaV2Contract();
    const baseEnvelope = normalizePersonaV2Envelope({
      schemaVersion: 1,
      personaId: 501,
      revision: null,
      spec: {
        identity: { name: "Joker", description: "Existing." },
        behavior: { traits: ["cynical"] },
      },
    }, contract).value;
    mocks.resolveOwnedPersona.mockReturnValue(persona);
    mocks.buildPersonaV2EnvelopeFromLegacy.mockReturnValue(baseEnvelope);
    mocks.store.createWorkspace.mockReturnValue({ ...savedWorkspace, operation: "MODIFY_PERSONA", personaId: 501 });

    const { createPersonaV2WorkspaceHandler } = await import("../controllers/personaV2WorkspaceController.js");
    const res = response();

    await createPersonaV2WorkspaceHandler({
      body: {
        operation: "MODIFY_PERSONA",
        personaId: 501,
        spec: { behavior: { traits: ["cynical", "diabolical"] } },
      },
    }, res);

    expect(res.statusCode).toBe(201);
    expect(mocks.resolveOwnedPersona).toHaveBeenCalledWith(expect.any(Object), res, 501);
    expect(mocks.buildPersonaV2EnvelopeFromLegacy).toHaveBeenCalledWith(persona, expect.any(Object));
    expect(mocks.store.createWorkspace).toHaveBeenCalledWith(expect.objectContaining({
      ownerId: 42,
      operation: "MODIFY_PERSONA",
      personaId: 501,
      baseEnvelope,
    }));
    expect(mocks.store.createWorkspace.mock.calls[0][0].envelope.spec.identity.name).toBe("Joker");
    expect(mocks.store.createWorkspace.mock.calls[0][0].envelope.spec.behavior.traits)
      .toEqual(["cynical", "diabolical"]);
  });

  it("does not create a workspace without an authenticated actor", async () => {
    mocks.getAuthenticatedActor.mockReturnValue(null);
    const { createPersonaV2WorkspaceHandler } = await import("../controllers/personaV2WorkspaceController.js");
    const res = response();

    await createPersonaV2WorkspaceHandler({ body: { operation: "CREATE_PERSONA" } }, res);

    expect(res.statusCode).toBe(401);
    expect(mocks.store.createWorkspace).not.toHaveBeenCalled();
  });

  it("appends bounded conversation turns through the owner-scoped controller", async () => {
    mocks.store.appendConversation.mockReturnValue({
      workspace: { ...savedWorkspace, version: 2 },
      conversation: [{ sequence: 1, role: "user", content: "More cynical." }],
    });
    const { appendPersonaV2WorkspaceConversationHandler } = await import("../controllers/personaV2WorkspaceController.js");
    const res = response();

    appendPersonaV2WorkspaceConversationHandler({
      params: { workspaceId: "workspace-1" },
      body: {
        expectedVersion: 1,
        turns: [{ role: "user", content: "More cynical." }],
      },
    }, res);

    expect(res.statusCode).toBe(200);
    expect(mocks.store.appendConversation).toHaveBeenCalledWith({
      id: "workspace-1",
      ownerId: 42,
      actorId: 42,
      expectedVersion: 1,
      turns: [{ role: "user", content: "More cynical." }],
    });
  });

  it("rejects an invalid MODIFY_PERSONA draft without persisting it", async () => {
    const modifyWorkspace = {
      ...savedWorkspace,
      operation: "MODIFY_PERSONA",
      personaId: 501,
      workingEnvelope: {
        schemaVersion: 1,
        personaId: 501,
        revision: 3,
        spec: {
          identity: { name: "Existing Persona", description: "Original description." },
          behavior: { traits: ["analytical"] },
        },
        provenance: {},
      },
    };
    mocks.store.getWorkspace.mockReturnValue(modifyWorkspace);

    const { savePersonaV2WorkspaceDraftHandler } = await import("../controllers/personaV2WorkspaceController.js");
    const res = response();

    await savePersonaV2WorkspaceDraftHandler({
      params: { workspaceId: "workspace-1" },
      body: {
        expectedVersion: 1,
        spec: {
          identity: {
            description: "Attempted invalid edit.",
            unrecognizedField: "must be rejected",
          },
        },
      },
    }, res);

    expect(res.statusCode).toBe(422);
    expect(res.body.error).toContain("requires clarification or correction");
    expect(res.body.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        path: "spec.identity.unrecognizedField",
        keyword: "additionalProperties",
      }),
    ]));
    expect(mocks.store.saveDraft).not.toHaveBeenCalled();
    expect(mocks.store.authorizeWorkspace).not.toHaveBeenCalled();
    expect(mocks.store.applyWorkspace).not.toHaveBeenCalled();
  });

  it("validates the persisted working envelope and records the matching workspace version", async () => {
    mocks.store.getWorkspace.mockReturnValue(savedWorkspace);
    mocks.store.recordValidation.mockReturnValue({ ...savedWorkspace, status: "validated", version: 2 });
    const { validatePersonaV2WorkspaceHandler } = await import("../controllers/personaV2WorkspaceController.js");
    const res = response();

    await validatePersonaV2WorkspaceHandler({ params: { workspaceId: "workspace-1" } }, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.valid).toBe(true);
    expect(mocks.store.recordValidation).toHaveBeenCalledWith(expect.objectContaining({
      id: "workspace-1",
      ownerId: 42,
      expectedVersion: 1,
      ok: true,
      issues: [],
    }));
  });


  it("applies only through the authorized workspace callback and returns the created persona id", async () => {
    mocks.store.applyWorkspace.mockImplementation(({ applyCanonical }) => {
      const result = applyCanonical({ db: {}, workspace: savedWorkspace, actorId: 42 });
      return { ...savedWorkspace, status: "applied", version: 4, personaId: result.personaId };
    });
    mocks.store.getEvents.mockReturnValue([{
      eventType: "workspace.applied",
      detail: { adapterResult: { operation: "CREATE_PERSONA", personaId: 77 } },
    }]);
    const { applyPersonaV2WorkspaceHandler } = await import("../controllers/personaV2WorkspaceController.js");
    const res = response();

    await applyPersonaV2WorkspaceHandler({
      params: { workspaceId: "workspace-1" },
      body: { expectedVersion: 3 },
    }, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.workspace.personaId).toBe(77);
    expect(res.body.result).toEqual({ operation: "CREATE_PERSONA", personaId: 77 });
    expect(mocks.applyPersonaV2Workspace).toHaveBeenCalledWith(expect.objectContaining({
      actorId: 42,
      contract: expect.any(Object),
    }));
  });

  it("maps workspace version conflicts to HTTP 409", async () => {
    mocks.store.getWorkspace.mockImplementation(() => {
      const error = new Error("stale");
      error.code = "WORKSPACE_VERSION_CONFLICT";
      error.currentVersion = 4;
      throw error;
    });
    const { getPersonaV2WorkspaceHandler } = await import("../controllers/personaV2WorkspaceController.js");
    const res = response();

    getPersonaV2WorkspaceHandler({ params: { workspaceId: "workspace-1" } }, res);

    expect(res.statusCode).toBe(409);
    expect(res.body.currentVersion).toBe(4);
  });
});
