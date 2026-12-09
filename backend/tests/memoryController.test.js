import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAllPersonalityMemory: vi.fn(() => [{ id: 101, content: "Scoped memory." }]),
  resolveOwnedPersona: vi.fn(() => true),
}));

vi.mock("../models/memoryModel.js", () => ({
  getAllPersonalityMemory: mocks.getAllPersonalityMemory,
  backfillMissingMemoryEmbeddings: vi.fn(),
  updateMemoryFact: vi.fn(),
  deleteMemoryFact: vi.fn(),
  refreshMemoryEmbedding: vi.fn(),
}));

vi.mock("../services/llmService.js", () => ({
  isEmbeddingConfigured: vi.fn(() => false),
  getEmbeddingModelName: vi.fn(() => ""),
}));

vi.mock("../gatekeeper/authorization.js", () => ({
  resolveOwnedMemory: vi.fn(),
  resolveOwnedPersona: mocks.resolveOwnedPersona,
}));

const { listMemoryHandler } = await import("../controllers/memoryController.js");

describe("memory journal controller scope", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAllPersonalityMemory.mockReturnValue([{ id: 101, content: "Scoped memory." }]);
    mocks.resolveOwnedPersona.mockReturnValue(true);
  });
  it("requests only the authenticated owner's persona-scoped memory rows", () => {
    const req = {
      params: { id: "25" },
      voxisUser: { id: 8 },
    };
    const res = { json: vi.fn() };

    listMemoryHandler(req, res);

    expect(mocks.resolveOwnedPersona).toHaveBeenCalledWith(req, res, 25);
    expect(mocks.getAllPersonalityMemory).toHaveBeenCalledWith(25, { userId: 8 });
    expect(res.json).toHaveBeenCalledWith([{ id: 101, content: "Scoped memory." }]);
  });

  it("does not load memory when the persona is not owned by the authenticated user", () => {
    mocks.resolveOwnedPersona.mockReturnValueOnce(false);
    const req = {
      params: { id: "25" },
      voxisUser: { id: 99 },
    };
    const res = { json: vi.fn() };

    listMemoryHandler(req, res);

    expect(mocks.getAllPersonalityMemory).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });
});
