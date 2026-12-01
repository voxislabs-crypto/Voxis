import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  actor: { localUserId: 7 },
  personality: { id: 42, name: "Test persona" },
  getAuthenticatedActor: vi.fn(),
  resolveOwnedPersona: vi.fn(),
  createApprovedVisualObservation: vi.fn(),
  deleteVisualObservation: vi.fn(),
  listVisualObservations: vi.fn(),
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
  draftVisualObservation: mocks.draftVisualObservation,
}));

const {
  approveVisualObservationHandler,
  deleteVisualObservationHandler,
  draftVisualObservationHandler,
  listVisualObservationsHandler,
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
});
