import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetAuthenticatedActor = vi.fn();
const mockResolveOwnedPersona = vi.fn();
const mockResolvePolicyContext = vi.fn();
const mockGetChatMessages = vi.fn();
const mockGetRecentChatMessagesForUser = vi.fn();

vi.mock("../gatekeeper/authorization.js", () => ({
  getAuthenticatedActor: mockGetAuthenticatedActor,
  resolveOwnedPersona: mockResolveOwnedPersona,
}));

vi.mock("../services/policyService.js", () => ({
  buildScientistEvidencePrompt: vi.fn(() => ""),
  buildModePolicyPrompt: vi.fn(() => ""),
  resolvePolicyContext: mockResolvePolicyContext,
}));

vi.mock("../services/visualMemoryService.js", () => ({
  buildVisualMemoryPromptSection: vi.fn(() => ""),
  buildWorkingVisionPromptSection: vi.fn(() => ""),
  captureStructuredVisionObservations: vi.fn(() => []),
  retrieveRelevantWorkingVisionObservations: vi.fn(() => []),
  retrieveVisualObservations: vi.fn(() => []),
}));

vi.mock("../models/chatModel.js", () => ({
  createChatMessage: vi.fn(),
  getChatMessages: mockGetChatMessages,
  getRecentChatMessages: vi.fn(),
  getRecentChatMessagesForUser: (...args) => mockGetRecentChatMessagesForUser(...args),
  getCanonicalChatHistory: vi.fn(() => []),
  getCanonicalChatHistoryCount: vi.fn(() => 0),
  getChatMessageCount: vi.fn(),
  getLatestModeForUserPersonality: vi.fn(),
  embedChatMessageAsync: vi.fn(),
  searchRawChatHistory: vi.fn(),
}));

const { chatHandler, chatHistoryHandler, personaOpenerHandler } = await import("../controllers/chatController.js");

function response() {
  const res = { statusCode: 200, body: null, headersSent: false };
  res.status = vi.fn((code) => {
    res.statusCode = code;
    return res;
  });
  res.json = vi.fn((body) => {
    res.body = body;
    return res;
  });
  res.setHeader = vi.fn();
  res.write = vi.fn();
  res.end = vi.fn();
  res.on = vi.fn();
  return res;
}

describe("chat identity authority", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAuthenticatedActor.mockReturnValue({ localUserId: 7, clerkUserId: "user_7" });
    mockResolvePolicyContext.mockReturnValue({ policy: { userId: 7, activeMode: "normal" } });
    mockGetRecentChatMessagesForUser.mockReturnValue([]);
  });

  it("uses the authenticated actor rather than a forged body userId", async () => {
    const req = {
      body: { personalityId: 24, message: "hello", userId: 999, mode: "normal" },
      voxisUser: { id: 7 },
    };
    const res = response();

    mockResolveOwnedPersona.mockReturnValue(null);
    await chatHandler(req, res, vi.fn());

    expect(mockResolvePolicyContext).toHaveBeenCalledWith({ userId: 7, requestedMode: "normal" });
    expect(mockResolveOwnedPersona).toHaveBeenCalledWith(req, res, 24);
  });

  it("uses the authenticated user's canonical scope for persona opener history", async () => {
    const req = {
      params: { id: "24" },
      body: { personalityId: 24, mode: "normal" },
      voxisUser: { id: 7 },
    };
    const res = response();

    mockResolveOwnedPersona.mockReturnValue({ id: 24, name: "Ara", voiceProfile: {} });
    mockGetRecentChatMessagesForUser.mockReturnValue([
      { role: "assistant", content: "Existing opener." },
    ]);

    await personaOpenerHandler(req, res, vi.fn());

    expect(mockGetRecentChatMessagesForUser).toHaveBeenCalledWith(24, 7, 1);
    expect(res.statusCode).toBe(409);
  });

  it("rejects inaccessible persona history before querying messages", () => {
    const req = { params: { id: "24" }, voxisUser: { id: 7 } };
    const res = response();

    mockResolveOwnedPersona.mockReturnValue(null);
    chatHistoryHandler(req, res, vi.fn());

    expect(mockResolveOwnedPersona).toHaveBeenCalledWith(req, res, 24);
    expect(mockGetChatMessages).not.toHaveBeenCalled();
  });
});
