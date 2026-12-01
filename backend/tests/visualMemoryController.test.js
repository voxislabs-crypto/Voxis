import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  actor: { localUserId: 7 },
  personality: { id: 42, name: "Test persona" },
  getAuthenticatedActor: vi.fn(),
  resolveOwnedPersona: vi.fn(),
  createApprovedVisualObservation: vi.fn(),
  deleteVisualObservation: vi.fn(),
  listVisualObservations: vi.fn(),
  createSelfVisualIdentitySample: vi.fn(),
  deleteSelfVisualIdentitySamples: vi.fn(),
  getSelfVisualIdentityImagePaths: vi.fn(),
  listSelfVisualIdentitySamples: vi.fn(),
  normalizeFaceDescriptor: vi.fn((value) => (
    Array.isArray(value) && value.length === 128 ? value : null
  )),
  deleteSelfReferenceImage: vi.fn(),
  saveSelfReferenceImage: vi.fn(),
  captureAutomaticVisualEvent: vi.fn(),
  draftVisualObservation: vi.fn(),
}));

vi.mock("../gatekeeper/authorization.js", () => ({
  getAuthenticatedActor: mocks.getAuthenticatedActor,
  resolveOwnedPersona: mocks.resolveOwnedPersona,
}));

vi.mock("../models/visualMemoryModel.js", () => ({
  createApprovedVisualObservation: mocks.createApprovedVisualObservation,
  deleteVisualObservation: mocks.deleteVisualObservation,
  listVisualObservations: mocks.listVisualObservations,
}));

vi.mock("../services/visualMemoryService.js", () => ({
  captureAutomaticVisualEvent: mocks.captureAutomaticVisualEvent,
  draftVisualObservation: mocks.draftVisualObservation,
}));
vi.mock("../services/visualIdentityStore.js", () => ({
  deleteSelfReferenceImage: mocks.deleteSelfReferenceImage,
  saveSelfReferenceImage: mocks.saveSelfReferenceImage,
}));
vi.mock("../models/visualIdentityModel.js", () => ({
  createSelfVisualIdentitySample: mocks.createSelfVisualIdentitySample,
  deleteSelfVisualIdentitySamples: mocks.deleteSelfVisualIdentitySamples,
  getSelfVisualIdentityImagePaths: mocks.getSelfVisualIdentityImagePaths,
  listSelfVisualIdentitySamples: mocks.listSelfVisualIdentitySamples,
  MAX_VISUAL_IDENTITY_SAMPLES: 5,
  normalizeFaceDescriptor: mocks.normalizeFaceDescriptor,
}));

const {
  approveVisualObservationHandler,
  deleteVisualObservationHandler,
  deleteSelfVisualIdentityHandler,
  draftVisualObservationHandler,
  enrollSelfVisualIdentityHandler,
  listVisualObservationsHandler,
  listSelfVisualIdentityHandler,
  recordAutomaticVisualEventHandler,
} = await import("../controllers/visualMemoryController.js");

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

beforeEach(() => {
  mocks.getAuthenticatedActor.mockReset().mockReturnValue(mocks.actor);
  mocks.resolveOwnedPersona.mockReset().mockReturnValue(mocks.personality);
  mocks.createApprovedVisualObservation.mockReset();
  mocks.deleteVisualObservation.mockReset();
  mocks.listVisualObservations.mockReset();
  mocks.createSelfVisualIdentitySample.mockReset();
  mocks.deleteSelfVisualIdentitySamples.mockReset();
  mocks.getSelfVisualIdentityImagePaths.mockReset();
  mocks.listSelfVisualIdentitySamples.mockReset();
  mocks.normalizeFaceDescriptor.mockReset().mockImplementation((value) => (
    Array.isArray(value) && value.length === 128 ? value : null
  ));
  mocks.deleteSelfReferenceImage.mockReset();
  mocks.saveSelfReferenceImage.mockReset();
  mocks.captureAutomaticVisualEvent.mockReset();
  mocks.draftVisualObservation.mockReset();
});

describe("visual memory controller", () => {
  it("requires an owned persona before generating an ephemeral draft", async () => {
    const res = response();
    mocks.draftVisualObservation.mockResolvedValue({
      draft: "A blue mug is on the desk.",
      sourceModel: "llava:latest",
    });

    await draftVisualObservationHandler({
      body: { personalityId: "42", frame: "data:image/jpeg;base64,AAAA" },
    }, res);

    expect(mocks.resolveOwnedPersona).toHaveBeenCalled();
    expect(mocks.draftVisualObservation).toHaveBeenCalledWith("data:image/jpeg;base64,AAAA");
    expect(res.body).toEqual({ draft: "A blue mug is on the desk.", sourceModel: "llava:latest" });
  });

  it("does not call inference for unauthenticated or unowned requests", async () => {
    mocks.getAuthenticatedActor.mockReturnValue(null);
    const unauthorized = response();
    await draftVisualObservationHandler({ body: { personalityId: 42, frame: "frame" } }, unauthorized);
    expect(unauthorized.statusCode).toBe(401);
    expect(mocks.draftVisualObservation).not.toHaveBeenCalled();

    mocks.getAuthenticatedActor.mockReturnValue(mocks.actor);
    mocks.resolveOwnedPersona.mockReturnValue(null);
    const notOwned = response();
    await draftVisualObservationHandler({ body: { personalityId: 99, frame: "frame" } }, notOwned);
    expect(mocks.draftVisualObservation).not.toHaveBeenCalled();
  });

  it("persists only an explicitly approved, user-edited observation", () => {
    const res = response();
    const observation = { id: 5, content: "A blue mug is beside the keyboard." };
    mocks.createApprovedVisualObservation.mockReturnValue(observation);

    approveVisualObservationHandler({
      body: {
        personalityId: 42,
        modelDraft: "A mug is beside the keyboard.",
        content: "A blue mug is beside the keyboard.",
        sourceModel: "llava:latest",
      },
    }, res);
    expect(res.statusCode).toBe(400);
    expect(mocks.createApprovedVisualObservation).not.toHaveBeenCalled();

    const approved = response();
    approveVisualObservationHandler({
      body: {
        personalityId: 42,
        modelDraft: "A mug is beside the keyboard.",
        content: " A blue mug is beside the keyboard. ",
        sourceModel: "llava:latest",
        approved: true,
      },
    }, approved);

    expect(approved.statusCode).toBe(201);
    expect(mocks.createApprovedVisualObservation).toHaveBeenCalledWith({
      userId: 7,
      personalityId: 42,
      modelDraft: "A mug is beside the keyboard.",
      content: "A blue mug is beside the keyboard.",
      sourceModel: "llava:latest",
    });
  });

  it("rejects malformed observation text before persistence", () => {
    const res = response();
    approveVisualObservationHandler({
      body: {
        personalityId: 42,
        modelDraft: { text: "A draft." },
        content: "A saved observation.",
        approved: true,
      },
    }, res);

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBe("modelDraft must be a string.");
    expect(mocks.createApprovedVisualObservation).not.toHaveBeenCalled();
  });

  it("lists and deletes only records within the authenticated user's persona", () => {
    const listRes = response();
    mocks.listVisualObservations.mockReturnValue([{ id: 5 }]);
    listVisualObservationsHandler({ query: { personalityId: "42" } }, listRes);
    expect(mocks.listVisualObservations).toHaveBeenCalledWith(7, 42);

    const deleteRes = response();
    mocks.deleteVisualObservation.mockReturnValue(false);
    deleteVisualObservationHandler({ params: { id: "5" }, query: { personalityId: "42" } }, deleteRes);
    expect(mocks.deleteVisualObservation).toHaveBeenCalledWith(5, 7, 42);
    expect(deleteRes.statusCode).toBe(404);
  });

  it("requires explicit consent and saves only a validated self enrollment", async () => {
    const body = {
      personalityId: 42,
      consent: true,
      image: "data:image/jpeg;base64,/9gBAv/Z",
      descriptor: Array(128).fill(0.01),
    };
    mocks.listSelfVisualIdentitySamples.mockReturnValue([]);
    mocks.saveSelfReferenceImage.mockResolvedValue("profiles/self/reference.jpg");
    mocks.createSelfVisualIdentitySample.mockReturnValue({
      id: 10,
      consentAt: "2026-12-01T00:00:00.000Z",
    });

    const res = response();
    await enrollSelfVisualIdentityHandler({ body }, res);

    expect(res.statusCode).toBe(201);
    expect(mocks.saveSelfReferenceImage).toHaveBeenCalledWith(body.image);
    expect(mocks.createSelfVisualIdentitySample).toHaveBeenCalledWith({
      userId: 7,
      descriptor: body.descriptor,
      imagePath: "profiles/self/reference.jpg",
      consentAt: expect.any(String),
    });
    expect(res.body).toMatchObject({ sampleCount: 1, ready: false, maxSamples: 5 });

    const denied = response();
    await enrollSelfVisualIdentityHandler({ body: { ...body, consent: false } }, denied);
    expect(denied.statusCode).toBe(400);
    expect(mocks.saveSelfReferenceImage).toHaveBeenCalledTimes(1);
  });

  it("lists identity samples and removes the local images before deleting profile rows", async () => {
    const sample = { id: 3, descriptor: Array(128).fill(0.01) };
    mocks.listSelfVisualIdentitySamples.mockReturnValue([sample, sample, sample]);
    const listRes = response();
    listSelfVisualIdentityHandler({ query: { personalityId: "42" } }, listRes);
    expect(listRes.body).toMatchObject({ samples: [sample, sample, sample], ready: true });

    mocks.getSelfVisualIdentityImagePaths.mockReturnValue([
      { id: 1, imagePath: "profiles/self/a.jpg" },
      { id: 2, imagePath: "profiles/self/b.jpg" },
    ]);
    mocks.deleteSelfVisualIdentitySamples.mockReturnValue(2);
    const deleteRes = response();
    await deleteSelfVisualIdentityHandler({ body: { personalityId: 42 } }, deleteRes);

    expect(mocks.deleteSelfReferenceImage).toHaveBeenNthCalledWith(1, "profiles/self/a.jpg");
    expect(mocks.deleteSelfReferenceImage).toHaveBeenNthCalledWith(2, "profiles/self/b.jpg");
    expect(mocks.deleteSelfVisualIdentitySamples).toHaveBeenCalledWith(7, [1, 2]);
    expect(deleteRes.body).toEqual({ ok: true, deleted: 2 });
  });

  it("requires background consent and saves only memory-worthy visual events", async () => {
    const body = {
      personalityId: 42,
      backgroundConsent: true,
      frame: "data:image/jpeg;base64,AAAA",
      context: "What is in my hand?",
    };
    const saved = response();
    mocks.captureAutomaticVisualEvent.mockResolvedValue({ id: 21 });
    await recordAutomaticVisualEventHandler({ body }, saved);

    expect(saved.body).toEqual({ saved: true, observationId: 21 });
    expect(mocks.captureAutomaticVisualEvent).toHaveBeenCalledWith({
      frame: { dataUrl: body.frame, localIdentity: null },
      userMessage: body.context,
      userId: 7,
      personalityId: 42,
    });

    const denied = response();
    await recordAutomaticVisualEventHandler({
      body: { ...body, backgroundConsent: false },
    }, denied);
    expect(denied.statusCode).toBe(400);
    expect(mocks.captureAutomaticVisualEvent).toHaveBeenCalledTimes(1);
  });
});
