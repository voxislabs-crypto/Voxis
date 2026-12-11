import "./setupDatabase.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { BRIEF_SAFETY_CEILING } from "../services/responseStrategy.js";

const mockGetPersonalityById = vi.fn();
const mockGetUserById = vi.fn();
const mockGetPersonaPreferences = vi.fn();
const mockGetRelevantPersonalityMemory = vi.fn();
const mockRecordPersonalityMemoryRetrievalAudit = vi.fn();
const mockGetRelevantUserMemory = vi.fn();
const mockBuildPersonaPromptPackage = vi.fn();
const mockGenerateChatCompletionWithMeta = vi.fn();
const mockMoodFromLabel = vi.fn();
const mockMoodToLabel = vi.fn();
const mockMoodToPromptFragment = vi.fn();
const mockAdvanceTurnMood = vi.fn();
const mockRunUserContextTurn = vi.fn();
const mockCreateChatMessage = vi.fn();
const mockEmbedChatMessageAsync = vi.fn();
const mockGetRecentChatMessagesForUser = vi.fn();
const mockSearchRawChatHistory = vi.fn();
const mockUpsertUserMemoryWithEmbedding = vi.fn();
const mockExtractUserMemoriesFromMessage = vi.fn();
const mockStageExtractedUserMemoryCandidates = vi.fn();
const mockGetLatestModeForUserPersonality = vi.fn(() => null);
const mockRetrieveVisualObservations = vi.fn();
const mockCaptureStructuredVisionObservations = vi.fn();
const mockBuildVisualMemoryPromptSection = vi.fn();
const mockRetrieveRelevantWorkingVisionObservations = vi.fn();
const mockBuildWorkingVisionPromptSection = vi.fn();
const mockBuildUserMemoryPromptSection = vi.fn();
const mockWriteExtractedPersonalityMemories = vi.fn(async () => []);

vi.mock("../models/personalityModel.js", () => ({
  getPersonalityById: mockGetPersonalityById,
}));

vi.mock("../models/userModel.js", () => ({
  getUserById: (...args) => mockGetUserById(...args),
  getUserProfile: () => ({ defaultMode: "normal", performanceTier: "balanced" }),
}));

vi.mock("../models/preferencesModel.js", () => ({
  getPersonaPreferences: (...args) => mockGetPersonaPreferences(...args),
}));

vi.mock("../models/chatModel.js", () => ({
  createChatMessage: (...args) => mockCreateChatMessage(...args),
  embedChatMessageAsync: (...args) => mockEmbedChatMessageAsync(...args),
  getRecentChatMessagesForUser: (...args) => mockGetRecentChatMessagesForUser(...args),
  searchRawChatHistory: (...args) => mockSearchRawChatHistory(...args),
  getLatestModeForUserPersonality: (...args) => mockGetLatestModeForUserPersonality(...args),
}));

vi.mock("../models/memoryModel.js", () => ({
  recordPersonalityMemoryRetrievalAudit: mockRecordPersonalityMemoryRetrievalAudit,
  getRelevantPersonalityMemory: mockGetRelevantPersonalityMemory,
}));

vi.mock("../models/userMemoryModel.js", () => ({
  getRelevantUserMemory: (...args) => mockGetRelevantUserMemory(...args),
  upsertUserMemoryWithEmbedding: (...args) => mockUpsertUserMemoryWithEmbedding(...args),
}));

vi.mock("../services/userMemoryService.js", () => ({
  buildUserMemoryPromptSection: (...args) => mockBuildUserMemoryPromptSection(...args),
  extractUserMemoriesFromMessage: (...args) => mockExtractUserMemoriesFromMessage(...args),
  stageExtractedUserMemoryCandidates: (...args) => mockStageExtractedUserMemoryCandidates(...args),
}));

vi.mock("../services/preferencesService.js", () => ({
  buildPersonaPreferencesPromptSection: (preferences) => (
    preferences?.length ? "== EMOTIONAL PREFERENCES ==\nAra loves astronomy." : ""
  ),
  buildUserEmotionalProfileSection: (memories) => (
    memories?.some((memory) => memory.memoryType === "user_likes")
      ? "== WHAT I KNOW ABOUT THIS USER ==\nKai responds positively to astronomy."
      : ""
  ),
}));

vi.mock("../services/llmService.js", () => ({
  buildPersonaPromptPackage: mockBuildPersonaPromptPackage,
  generateChatCompletionWithMeta: mockGenerateChatCompletionWithMeta,
}));

vi.mock("../services/moodEngine.js", () => ({
  moodFromLabel: mockMoodFromLabel,
  moodToLabel: mockMoodToLabel,
  moodToPromptFragment: mockMoodToPromptFragment,
}));

vi.mock("../services/turnMood.js", () => ({
  advanceTurnMood: (...args) => mockAdvanceTurnMood(...args),
}));

vi.mock("../services/userContextTurn.js", () => ({
  runUserContextTurn: (...args) => mockRunUserContextTurn(...args),
}));

vi.mock("../services/visualMemoryService.js", () => ({
  retrieveVisualObservations: (...args) => mockRetrieveVisualObservations(...args),
  captureStructuredVisionObservations: (...args) => mockCaptureStructuredVisionObservations(...args),
  buildVisualMemoryPromptSection: (...args) => mockBuildVisualMemoryPromptSection(...args),
  retrieveRelevantWorkingVisionObservations: (...args) => (
    mockRetrieveRelevantWorkingVisionObservations(...args)
  ),
  buildWorkingVisionPromptSection: (...args) => mockBuildWorkingVisionPromptSection(...args),
  selectTargetedVisionQuestion: vi.fn(() => null),
}));

vi.mock("../services/personalityMemoryWrite.js", () => ({
  writeExtractedPersonalityMemories: (...args) => mockWriteExtractedPersonalityMemories(...args),
}));

const {
  prepareInternalChatTurn,
  internalChatHandler,
  persistAdvancedChatTurn,
} = await import("../controllers/internalChatController.js");

function mockRes() {
  const res = { statusCode: 200, body: null };
  res.status = vi.fn((code) => {
    res.statusCode = code;
    return res;
  });
  res.json = vi.fn((body) => {
    res.body = body;
    return res;
  });
  return res;
}

function personality() {
  return {
    id: 7,
    name: "Ara",
    mood: "calm",
    moodState: { valence: 0.2, arousal: -0.1, dominance: 0.3 },
    moodBaseline: { valence: 0.1, arousal: -0.2, dominance: 0.2 },
  };
}

describe("internalChatHandler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockWriteExtractedPersonalityMemories.mockResolvedValue([]);
    mockGetPersonalityById.mockReturnValue(personality());
    mockGetUserById.mockReturnValue({ id: 7, displayName: "Kai", ageBand: "adult" });
    mockGetPersonaPreferences.mockReturnValue([]);
    mockGetRelevantPersonalityMemory.mockResolvedValue([{ content: "likes rain", importance: 5 }]);
    mockGetRelevantUserMemory.mockResolvedValue([
      { content: "The user is currently at home.", memoryType: "context" },
    ]);
    mockRetrieveVisualObservations.mockReturnValue([]);
    mockCaptureStructuredVisionObservations.mockResolvedValue([]);
    mockRetrieveRelevantWorkingVisionObservations.mockReturnValue([]);
    mockBuildVisualMemoryPromptSection.mockImplementation((observations) => (
      observations.length ? "== USER-APPROVED VISUAL OBSERVATIONS ==\nA saved room observation." : ""
    ));
    mockBuildWorkingVisionPromptSection.mockImplementation((observations) => (
      observations.length ? "== RELEVANT RECENT VISUAL OBSERVATIONS ==\nA recent mug observation." : ""
    ));
    mockBuildUserMemoryPromptSection.mockImplementation((memories) => (
      memories?.length ? "== USER CONTEXT ==\nThe user is currently at home." : ""
    ));
    mockBuildPersonaPromptPackage.mockReturnValue({ prompt: "YOU ARE ARA" });
    mockMoodFromLabel.mockReturnValue({ valence: 0, arousal: 0, dominance: 0 });
    mockMoodToLabel.mockReturnValue("calm");
    mockMoodToPromptFragment.mockReturnValue("MOOD FRAGMENT");
    mockGenerateChatCompletionWithMeta.mockResolvedValue({
      reply: "The other two seats missed the constraint.",
      model: "llama3.1",
      usage: { total_tokens: 42 },
    });
    mockCreateChatMessage.mockImplementation(({ role }) => ({ id: role === "user" ? 11 : 12 }));
    mockEmbedChatMessageAsync.mockResolvedValue(undefined);
    mockGetRecentChatMessagesForUser.mockReturnValue([]);
    mockSearchRawChatHistory.mockResolvedValue([]);
    mockUpsertUserMemoryWithEmbedding.mockResolvedValue(undefined);
    mockExtractUserMemoriesFromMessage.mockReturnValue([]);
    mockAdvanceTurnMood.mockResolvedValue({
      newMood: { valence: 0.2, arousal: -0.1, dominance: 0.3 },
      moodLabel: "calm",
      moodBaseline: { valence: 0.1, arousal: -0.2, dominance: 0.2 },
    });
    mockRunUserContextTurn.mockReturnValue({
      affect: { valence: -0.4, arousal: 0.5, intent: "vent", confidence: 0.7 },
      userModel: { scopeKey: "user:7" },
      theoryOfMind: { note: "wants acknowledgment" },
      adaptation: { promptFragment: "Adaptation: acknowledge the feeling" },
      flags: { affect: true, model: true, theory: true, adaptation: true },
    });
  });

  it("includes the resolved shared context in the canonical voice snapshot", async () => {
    mockGetRecentChatMessagesForUser.mockReturnValue([
      { role: "user", content: "Earlier message" },
      { role: "assistant", content: "Earlier reply" },
    ]);
    const prepared = await prepareInternalChatTurn({
      isVoiceTurn: true,
      moodUserId: 7,
      body: {
        personalityId: 7,
        turnId: "voice-context-001",
        messages: [
          { role: "user", content: "Earlier message" },
          { role: "assistant", content: "Earlier reply" },
          { role: "user", content: "How are you?" },
        ],
      },
    });

    expect(prepared.ok).toBe(true);
    expect(prepared.canonicalTurn).toMatchObject({
      turn: { turnId: "voice-context-001", channel: "voice" },
      identity: { personalityId: 7, ownerId: 7, scopeKey: "7:7" },
      context: {
        conversation: {
          currentMessage: "How are you?",
          history: [
            { role: "user", content: "Earlier message" },
            { role: "assistant", content: "Earlier reply" },
          ],
        },
        affect: { mood: prepared.moodState, baseline: prepared.moodBaseline },
        memory: { personaFacts: prepared.memoryFacts },
        temporal: expect.any(Object),
        cognition: { responseStrategy: expect.any(Object) },
      },
      channelContext: { interruption: { reconciliationEnabled: true } },
    });
    expect(prepared.canonicalTurn.context).not.toHaveProperty("channel");
    expect(Object.isFrozen(prepared.canonicalTurn.context)).toBe(true);
  });

  it("injects the authenticated user's display name into live-call persona context", async () => {
    const prepared = await prepareInternalChatTurn({
      isVoiceTurn: true,
      moodUserId: 7,
      body: {
        personalityId: 7,
        messages: [{ role: "user", content: "What's my name?" }],
      },
    });

    expect(prepared.ok).toBe(true);
    expect(mockGetUserById).toHaveBeenCalledWith(7);
    expect(mockBuildPersonaPromptPackage).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(Array),
      "What's my name?",
      expect.objectContaining({ userName: "Kai" }),
    );
  });

  it("retrieves independent memories concurrently and skips irrelevant visual memory", async () => {
    let resolvePersonaMemory;
    let resolveUserMemory;
    mockGetRelevantPersonalityMemory.mockImplementation(() => new Promise((resolve) => {
      resolvePersonaMemory = resolve;
    }));
    mockGetRelevantUserMemory.mockImplementation(() => new Promise((resolve) => {
      resolveUserMemory = resolve;
    }));

    const preparedPromise = prepareInternalChatTurn({
      moodUserId: 7,
      body: {
        personalityId: 7,
        messages: [{ role: "user", content: "Do you remember what I said about photosynthesis?" }],
      },
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(mockGetRelevantPersonalityMemory).toHaveBeenCalledOnce();
    expect(mockGetRelevantUserMemory).toHaveBeenCalledOnce();
    expect(mockRetrieveVisualObservations).not.toHaveBeenCalled();

    resolvePersonaMemory([{ content: "likes rain", importance: 5 }]);
    resolveUserMemory([{ content: "lives nearby", memoryType: "context" }]);
    const prepared = await preparedPromise;

    expect(prepared.ok).toBe(true);
    expect(prepared.performanceTracker.snapshot().stages).toMatchObject({
      personaMemoryRetrieval: { invocationCount: 1 },
      userMemoryRetrieval: { invocationCount: 1 },
      visualMemoryRetrieval: { invocationCount: 0 },
    });
  });

  it("adds scoped raw recall to a personal voice turn and writes inferred user memories", async () => {
    mockGetRecentChatMessagesForUser.mockReturnValue([
      { role: "user", content: "I prefer concise replies.", deliveryStatus: "complete" },
      { role: "assistant", content: "Understood.", deliveryStatus: "complete" },
    ]);
    mockSearchRawChatHistory.mockResolvedValue([
      { content: "I prefer concise replies.", assistantReply: "Understood." },
    ]);
    mockExtractUserMemoriesFromMessage.mockReturnValue([
      { memoryType: "preference", content: "User prefers concise replies", importance: 7 },
    ]);

    const res = mockRes();
    await internalChatHandler({
      isVoiceTurn: true,
      moodUserId: 7,
      advanceMood: true,
      body: {
        personalityId: 7,
        messages: [{ role: "user", content: "Do you remember how I like replies?" }],
      },
    }, res, vi.fn());

    expect(res.statusCode).toBe(200);
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockStageExtractedUserMemoryCandidates).toHaveBeenCalledWith(expect.objectContaining({
      userId: 7,
      personalityId: 7,
      message: "Do you remember how I like replies?",
      sourceModality: "voice",
      sourceTurnId: expect.any(String),
      sourceOccurredAt: expect.any(String),
    }));
    expect(mockSearchRawChatHistory).toHaveBeenCalledWith(7, 7, "Do you remember how I like replies?", 3);
    const [llmMessages] = mockGenerateChatCompletionWithMeta.mock.calls[0];
    expect(llmMessages.some((message) => String(message.content).includes("RECALLED PAST CONVERSATION MOMENTS"))).toBe(true);
  });

  it("returns plain JSON and injects extraContext ahead of the caller messages", async () => {
    const res = mockRes();
    await internalChatHandler({
      body: {
        personalityId: 7,
        extraContext: "Seat A says expand the harbor. Seat B says keep it small.",
        temperature: 0.4,
        messages: [
          { role: "system", content: "You are the critic seat." },
          { role: "user", content: "Critique the harbor plan." },
        ],
      },
    }, res, vi.fn());

    expect(res.statusCode).toBe(200);
    expect(mockGetRecentChatMessagesForUser).not.toHaveBeenCalled();
    expect(res.body).toEqual({
      text: "The other two seats missed the constraint.",
      personalityId: 7,
      personalityName: "Ara",
      model: "llama3.1",
      usage: { total_tokens: 42 },
    });

    expect(mockGetRelevantPersonalityMemory).not.toHaveBeenCalled();
    expect(mockAdvanceTurnMood).toHaveBeenCalledWith({
      personality: expect.objectContaining({ id: 7 }),
      userId: null,
      message: "Critique the harbor plan.",
      recentMessages: [{ role: "system", content: "You are the critic seat." }],
      turnId: expect.any(String),
      signal: null,
      turnPerformance: expect.objectContaining({ recordProviderAttempt: expect.any(Function) }),
    });
    expect(mockRunUserContextTurn).toHaveBeenCalledWith({
      message: "Critique the harbor plan.",
      history: [{ role: "system", content: "You are the critic seat." }],
      userId: null,
      personalityId: 7,
      sessionKey: "7:anon",
    });
    expect(mockAdvanceTurnMood.mock.invocationCallOrder[0]).toBeLessThan(
      mockRunUserContextTurn.mock.invocationCallOrder[0],
    );
    expect(mockBuildPersonaPromptPackage).toHaveBeenCalledWith(
      expect.objectContaining({ id: 7 }),
      [],
      "Critique the harbor plan.",
      expect.objectContaining({
        currentMoodLabel: "calm",
        conversationKey: "7:anon",
        userContext: expect.objectContaining({
          affect: expect.objectContaining({ intent: "vent" }),
        }),
        responseStrategy: expect.objectContaining({
          length: "brief",
          maxTokensHint: BRIEF_SAFETY_CEILING,
          target: expect.objectContaining({ minSentences: 1, maxSentences: 3, minTokens: 40 }),
        }),
      }),
    );

    const [llmMessages, options] = mockGenerateChatCompletionWithMeta.mock.calls[0];
    expect(options).toEqual(expect.objectContaining({ temperature: 0.4, maxTokens: BRIEF_SAFETY_CEILING, signal: null }));
    expect(llmMessages.map((message) => message.role)).toEqual([
      "system",
      "system",
      "system",
      "system",
      "system",
      "system",
      "user",
    ]);
    expect(llmMessages[0].content).toContain("== INTERACTION CORE ==");
    expect(llmMessages[0].content).toContain("Soft interaction mode: mixed");
    expect(llmMessages[1].content).toBe("YOU ARE ARA");
    expect(llmMessages[2].content).toContain("Seat A says expand the harbor.");
    expect(llmMessages[3].content).toBe("You are the critic seat.");
    expect(llmMessages[4].content).toBe("MOOD FRAGMENT");
    expect(llmMessages[5].content).toContain("[RELATIONAL ENGAGEMENT]");
    expect(llmMessages[6].content).toBe("Critique the harbor plan.");
    expect(mockCreateChatMessage).not.toHaveBeenCalled();
    expect(res.body).not.toHaveProperty("moodState");
    expect(res.body).not.toHaveProperty("userContext");
    expect(res.body).not.toHaveProperty("responseStrategy");
  });

  it("injects only application-relevant working vision context", async () => {
    mockRetrieveRelevantWorkingVisionObservations.mockReturnValue([
      { record: { sceneSummary: "A blue mug sits beside a keyboard.", entities: [] } },
    ]);
    const res = mockRes();

    await internalChatHandler({
      moodUserId: 7,
      body: {
        personalityId: 7,
        messages: [{ role: "user", content: "What is in the picture with the mug?" }],
      },
    }, res, vi.fn());

    expect(mockRetrieveRelevantWorkingVisionObservations).toHaveBeenCalledWith(
      7,
      7,
      {
        currentTopics: "What is in the picture with the mug?",
        openLoopHints: [],
        goals: undefined,
        memoryFacts: [{ content: "likes rain", importance: 5 }],
      },
    );
    const [llmMessages] = mockGenerateChatCompletionWithMeta.mock.calls[0];
    expect(llmMessages).toContainEqual(expect.objectContaining({
      role: "system",
      content: expect.stringContaining("== RELEVANT RECENT VISUAL OBSERVATIONS =="),
    }));
  });

  it("uses the current persona and attaches only the vision frame supplied for this turn", async () => {
    const frame = "data:image/jpeg;base64,AAAA";
    const currentPersonality = {
      ...personality(),
      description: "Current persona state.",
    };
    mockGetPersonalityById.mockReturnValue(currentPersonality);
    const res = mockRes();

    await internalChatHandler({
      moodUserId: 7,
      body: {
        personalityId: 7,
        messages: [{ role: "user", content: "Where am I?" }],
        visionFrames: [frame],
      },
    }, res, vi.fn());

    expect(res.statusCode).toBe(200);
    expect(mockBuildPersonaPromptPackage).toHaveBeenCalledWith(
      expect.objectContaining({ description: "Current persona state." }),
      [{ content: "likes rain", importance: 5 }],
      "Where am I?",
      expect.any(Object),
    );
    expect(mockCaptureStructuredVisionObservations).toHaveBeenCalledWith({
      frames: [frame],
      userId: 7,
      personalityId: 7,
    });
    const [llmMessages] = mockGenerateChatCompletionWithMeta.mock.calls[0];
    expect(llmMessages).toContainEqual(expect.objectContaining({
      role: "system",
      content: expect.stringContaining("== PRIVATE LIVE VISION CONTEXT =="),
    }));
    expect(llmMessages.at(-1)).toEqual({
      role: "user",
      content: [
        { type: "text", text: "Where am I?" },
        { type: "image_url", image_url: { url: frame } },
      ],
    });
  });

  it("does not accept an unowned frame that cannot be persisted", async () => {
    const res = mockRes();
    await internalChatHandler({
      body: {
        personalityId: 7,
        messages: [{ role: "user", content: "What is visible?" }],
        visionFrames: ["data:image/jpeg;base64,AAAA"],
      },
    }, res, vi.fn());

    expect(res.statusCode).toBe(401);
    expect(res.body.error).toContain("user-scoped observation owner");
    expect(mockCaptureStructuredVisionObservations).not.toHaveBeenCalled();
    expect(mockGenerateChatCompletionWithMeta).not.toHaveBeenCalled();
  });

  it("injects only user-scoped memory and visual observations for an authenticated live turn", async () => {
    const frame = "data:image/jpeg;base64,AAAA";
    mockGetPersonaPreferences.mockReturnValue([
      { prefType: "loves", content: "astronomy" },
    ]);
    mockGetRelevantUserMemory.mockResolvedValue([
      { content: "Kai responds positively to astronomy.", memoryType: "user_likes" },
    ]);
    mockRetrieveVisualObservations.mockReturnValue([{ content: "A saved room observation." }]);
    const res = mockRes();

    await internalChatHandler({
      advanceMood: true,
      moodUserId: 7,
      body: {
        personalityId: 7,
        messages: [{ role: "user", content: "Where am I?" }],
        visionFrames: [frame],
      },
    }, res, vi.fn());

    expect(res.statusCode).toBe(200);
    expect(mockGetRelevantUserMemory).toHaveBeenCalledWith(
      7,
      "Where am I?",
      4,
      { personalityId: 7 },
    );
    expect(mockRetrieveVisualObservations).toHaveBeenCalledWith(7, 7, "Where am I?", 3);
    expect(mockBuildPersonaPromptPackage).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(Array),
      "Where am I?",
      expect.objectContaining({ conversationKey: "7:7" }),
    );
    const [llmMessages] = mockGenerateChatCompletionWithMeta.mock.calls[0];
    expect(llmMessages).toContainEqual(expect.objectContaining({
      role: "system",
      content: expect.stringContaining("The user is currently at home."),
    }));
    expect(llmMessages).toContainEqual(expect.objectContaining({
      role: "system",
      content: expect.stringContaining("A saved room observation."),
    }));
    expect(llmMessages).toContainEqual(expect.objectContaining({
      role: "system",
      content: expect.stringContaining("Ara loves astronomy."),
    }));
    expect(llmMessages).toContainEqual(expect.objectContaining({
      role: "system",
      content: expect.stringContaining("Kai responds positively to astronomy."),
    }));
    expect(llmMessages.at(-1).content).toEqual(expect.arrayContaining([
      { type: "image_url", image_url: { url: frame } },
    ]));
  });

  it("rejects malformed vision context without calling the model", async () => {
    const res = mockRes();

    await internalChatHandler({
      body: {
        personalityId: 7,
        messages: [{ role: "user", content: "Where am I?" }],
        visionFrames: ["data:image/png;base64,AAAA"],
      },
    }, res, vi.fn());

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain("JPEG");
    expect(mockGenerateChatCompletionWithMeta).not.toHaveBeenCalled();
  });

  it("keeps a visual interpretation in ordered chat history without extracting long-term persona memory", async () => {
    const prepared = {
      advanceMood: true,
      visionFramesAttached: true,
      personality: personality(),
      personalityId: 7,
      queryText: "What is this?",
      memoryFacts: [],
    };

    expect(persistAdvancedChatTurn(prepared, "I can see an A&W Root Beer can.")).toBe(true);
    await new Promise((resolve) => setImmediate(resolve));

    expect(mockCreateChatMessage).toHaveBeenNthCalledWith(1, {
      personalityId: 7,
      role: "user",
      content: "What is this?",
      userId: null,
      mode: "",
    });
    expect(mockCreateChatMessage).toHaveBeenNthCalledWith(2, {
      personalityId: 7,
      role: "assistant",
      content: "I can see an A&W Root Beer can.",
      userId: null,
      mode: "",
    });
    expect(mockWriteExtractedPersonalityMemories).not.toHaveBeenCalled();
  });

  it("extracts user-authored identity from a visual voice turn without storing persona memory", async () => {
    const prepared = {
      advanceMood: true,
      visionFramesAttached: true,
      moodUserId: 7,
      personality: personality(),
      personalityId: 7,
      queryText: "My name is Kai.",
      memoryFacts: [],
      canonicalTurn: { turn: { turnId: "visual-name-turn" } },
    };

    persistAdvancedChatTurn(prepared, "Got it, Kai.");
    await new Promise((resolve) => setImmediate(resolve));

    expect(mockStageExtractedUserMemoryCandidates).toHaveBeenCalledWith(expect.objectContaining({
      userId: 7,
      personalityId: 7,
      message: "My name is Kai.",
      sourceModality: "voice",
      sourceTurnId: "visual-name-turn",
      sourceOccurredAt: undefined,
    }));
    expect(mockWriteExtractedPersonalityMemories).not.toHaveBeenCalled();
  });

  it("steps per-user mood for a signed-in live call", async () => {
    mockAdvanceTurnMood.mockResolvedValue({
      newMood: { valence: -0.4, arousal: 0.6, dominance: 0.2 },
      moodLabel: "annoyed",
      moodBaseline: { valence: 0.1, arousal: -0.2, dominance: 0.2 },
    });
    const res = mockRes();
    await internalChatHandler({
      advanceMood: true,
      moodUserId: 7,
      body: {
        personalityId: 7,
        messages: [
          { role: "assistant", content: "Earlier note." },
          { role: "user", content: "That plan is a mess." },
        ],
      },
    }, res, vi.fn());

    expect(res.statusCode).toBe(200);
    expect(res.body.moodState).toEqual({ valence: -0.4, arousal: 0.6, dominance: 0.2 });
    expect(res.body.moodLabel).toBe("annoyed");
    expect(mockAdvanceTurnMood).toHaveBeenCalledWith({
      personality: expect.objectContaining({ id: 7 }),
      userId: 7,
      message: "That plan is a mess.",
      recentMessages: [{ role: "assistant", content: "Earlier note." }],
      turnId: expect.any(String),
      signal: null,
      turnPerformance: expect.objectContaining({ recordProviderAttempt: expect.any(Function) }),
    });
    expect(mockMoodToPromptFragment).toHaveBeenCalledWith(
      { valence: -0.4, arousal: 0.6, dominance: 0.2 },
      { valence: 0.1, arousal: -0.2, dominance: 0.2 },
      undefined,
      {
        personality: expect.objectContaining({ id: 7, name: "Ara" }),
        message: "That plan is a mess.",
      },
    );
    expect(mockRunUserContextTurn).toHaveBeenCalledWith({
      message: "That plan is a mess.",
      history: [{ role: "assistant", content: "Earlier note." }],
      userId: 7,
      personalityId: 7,
      sessionKey: "7:7",
    });
    expect(mockAdvanceTurnMood.mock.invocationCallOrder[0]).toBeLessThan(
      mockRunUserContextTurn.mock.invocationCallOrder[0],
    );
    expect(mockRunUserContextTurn.mock.invocationCallOrder[0]).toBeLessThan(
      mockBuildPersonaPromptPackage.mock.invocationCallOrder[0],
    );
    expect(mockBuildPersonaPromptPackage).toHaveBeenCalledWith(
      expect.objectContaining({ id: 7 }),
      [],
      "That plan is a mess.",
      expect.objectContaining({
        currentMoodLabel: "annoyed",
        userContext: expect.objectContaining({
          affect: expect.objectContaining({ intent: "vent" }),
        }),
        responseStrategy: expect.objectContaining({
          length: "normal",
          reason: "Ordinary exchange.",
        }),
      }),
    );
    expect(mockGenerateChatCompletionWithMeta.mock.calls[0][1]).toMatchObject({
      temperature: 0.85,
      maxTokens: null,
      signal: null,
    });
    expect(res.body).not.toHaveProperty("userContext");
    expect(res.body).not.toHaveProperty("responseStrategy");
    expect(mockCreateChatMessage).toHaveBeenNthCalledWith(1, {
      personalityId: 7,
      role: "user",
      content: "That plan is a mess.",
      userId: 7,
      mode: "",
    });
    expect(mockCreateChatMessage).toHaveBeenNthCalledWith(2, {
      personalityId: 7,
      role: "assistant",
      content: "The other two seats missed the constraint.",
      userId: 7,
      mode: "",
    });
  });

  it("caps a short live greeting the same way text does", async () => {
    mockAdvanceTurnMood.mockResolvedValue({
      newMood: { valence: 0.2, arousal: 0.1, dominance: 0.2 },
      moodLabel: "calm",
      moodBaseline: { valence: 0.1, arousal: -0.2, dominance: 0.2 },
    });
    mockRunUserContextTurn.mockReturnValue({
      affect: { valence: 0.2, arousal: 0.2, intent: "greet", confidence: 0.8 },
      userModel: { scopeKey: "user:7" },
      theoryOfMind: null,
      adaptation: null,
      flags: { affect: true, model: true, theory: true, adaptation: true },
    });
    const res = mockRes();
    await internalChatHandler({
      advanceMood: true,
      moodUserId: 7,
      body: {
        personalityId: 7,
        messages: [{ role: "user", content: "hey" }],
      },
    }, res, vi.fn());

    expect(res.statusCode).toBe(200);
    const strategy = mockBuildPersonaPromptPackage.mock.calls[0][3].responseStrategy;
    expect(strategy).toEqual(expect.objectContaining({
      length: "brief",
      maxTokensHint: BRIEF_SAFETY_CEILING,
      target: expect.objectContaining({ minSentences: 1, maxSentences: 3 }),
    }));
    expect(mockGenerateChatCompletionWithMeta.mock.calls[0][1]).toMatchObject({
      temperature: 0.85,
      maxTokens: BRIEF_SAFETY_CEILING,
      signal: null,
    });
    expect(res.body).not.toHaveProperty("responseStrategy");
  });

  it("leaves the live length cap off when the response-strategy flag is off", async () => {
    const previous = process.env.VOXIS_RESPONSE_STRATEGY;
    process.env.VOXIS_RESPONSE_STRATEGY = "0";
    mockAdvanceTurnMood.mockResolvedValue({
      newMood: { valence: 0.2, arousal: 0.1, dominance: 0.2 },
      moodLabel: "calm",
      moodBaseline: { valence: 0.1, arousal: -0.2, dominance: 0.2 },
    });
    const res = mockRes();
    try {
      await internalChatHandler({
        advanceMood: true,
        moodUserId: 7,
        body: {
          personalityId: 7,
          messages: [{ role: "user", content: "hey" }],
        },
      }, res, vi.fn());
    } finally {
      if (previous === undefined) delete process.env.VOXIS_RESPONSE_STRATEGY;
      else process.env.VOXIS_RESPONSE_STRATEGY = previous;
    }

    expect(res.statusCode).toBe(200);
    expect(mockBuildPersonaPromptPackage.mock.calls[0][3].responseStrategy).toBeNull();
    expect(mockGenerateChatCompletionWithMeta.mock.calls[0][1]).toMatchObject({
      temperature: 0.85,
      maxTokens: null,
      signal: null,
    });
  });

  it("scopes an anonymous live turn the same way anonymous text does", async () => {
    mockAdvanceTurnMood.mockResolvedValue({
      newMood: { valence: 0.1, arousal: 0, dominance: 0.2 },
      moodLabel: "calm",
      moodBaseline: { valence: 0.1, arousal: -0.2, dominance: 0.2 },
    });
    const res = mockRes();
    await internalChatHandler({
      advanceMood: true,
      moodUserId: null,
      body: {
        personalityId: 7,
        messages: [
          { role: "user", content: "Hello there." },
          { role: "system", content: "Keep the reply short." },
        ],
      },
    }, res, vi.fn());

    expect(res.statusCode).toBe(200);
    expect(mockRunUserContextTurn).toHaveBeenCalledWith({
      message: "Hello there.",
      history: [],
      userId: null,
      personalityId: 7,
      sessionKey: "7:anon",
    });
    expect(mockCreateChatMessage).toHaveBeenNthCalledWith(1, expect.objectContaining({
      personalityId: 7,
      role: "user",
      content: "Hello there.",
      userId: null,
    }));
    expect(mockCreateChatMessage).toHaveBeenNthCalledWith(2, expect.objectContaining({
      role: "assistant",
      userId: null,
    }));
    expect(res.body).not.toHaveProperty("userContext");
  });

  it("still answers a live turn when the user-context layers throw", async () => {
    mockAdvanceTurnMood.mockResolvedValue({
      newMood: { valence: 0.1, arousal: 0, dominance: 0.2 },
      moodLabel: "calm",
      moodBaseline: { valence: 0.1, arousal: -0.2, dominance: 0.2 },
    });
    mockRunUserContextTurn.mockImplementation(() => {
      throw new Error("context down");
    });
    const res = mockRes();
    await internalChatHandler({
      advanceMood: true,
      moodUserId: 7,
      body: {
        personalityId: 7,
        messages: [{ role: "user", content: "Hello" }],
      },
    }, res, vi.fn());

    expect(res.statusCode).toBe(200);
    expect(res.body.text).toBe("The other two seats missed the constraint.");
    expect(mockBuildPersonaPromptPackage.mock.calls[0][3].userContext).toBeNull();
  });

  it("accepts systemAppend as an alias for extraContext", async () => {
    const res = mockRes();
    await internalChatHandler({
      body: {
        personalityId: "7",
        systemAppend: "Peer proposal: delay the vote.",
        messages: [{ role: "user", content: "Respond." }],
      },
    }, res, vi.fn());

    const [llmMessages] = mockGenerateChatCompletionWithMeta.mock.calls[0];
    expect(res.statusCode).toBe(200);
    expect(llmMessages[2].content).toContain("Peer proposal: delay the vote.");
  });

  it("returns 404 when the personality does not exist", async () => {
    mockGetPersonalityById.mockReturnValue(null);
    const res = mockRes();
    await internalChatHandler({
      body: {
        personalityId: 99,
        messages: [{ role: "user", content: "Hello" }],
      },
    }, res, vi.fn());

    expect(res.statusCode).toBe(404);
    expect(mockGenerateChatCompletionWithMeta).not.toHaveBeenCalled();
  });

  it("returns 400 when messages are missing", async () => {
    const res = mockRes();
    await internalChatHandler({
      body: { personalityId: 7, messages: [] },
    }, res, vi.fn());

    expect(res.statusCode).toBe(400);
    expect(mockGenerateChatCompletionWithMeta).not.toHaveBeenCalled();
  });

  it("passes provider rate-limit status through", async () => {
    const error = new Error("LLM request failed with 429: slow down");
    error.statusCode = 429;
    mockGenerateChatCompletionWithMeta.mockRejectedValue(error);
    const res = mockRes();
    const next = vi.fn();

    await internalChatHandler({
      body: {
        personalityId: 7,
        messages: [{ role: "user", content: "Hello" }],
      },
    }, res, next);

    expect(res.statusCode).toBe(429);
    expect(res.body.error).toContain("429");
    expect(next).not.toHaveBeenCalled();
  });

  it("still answers when memory retrieval fails", async () => {
    mockGetRelevantPersonalityMemory.mockRejectedValue(new Error("embed down"));
    const res = mockRes();
    await internalChatHandler({
      body: {
        personalityId: 7,
        messages: [{ role: "user", content: "Hello" }],
      },
    }, res, vi.fn());

    expect(res.statusCode).toBe(200);
    expect(mockBuildPersonaPromptPackage).toHaveBeenCalledWith(
      expect.anything(),
      [],
      "Hello",
      expect.any(Object),
    );
  });

  it("reports the LLM stage duration and outcome through the optional llmTiming callback", async () => {
    mockGenerateChatCompletionWithMeta.mockResolvedValue({
      reply: "The other two seats missed the constraint.",
      model: "llama3.1",
      usage: { total_tokens: 42 },
    });
    const llmTiming = vi.fn();
    const res = mockRes();
    await internalChatHandler({
      body: {
        personalityId: 7,
        messages: [{ role: "user", content: "Hello" }],
      },
      llmTiming,
    }, res, vi.fn());

    expect(res.statusCode).toBe(200);
    expect(llmTiming).toHaveBeenCalledTimes(1);
    expect(llmTiming.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        event: "voice.stage",
        stage: "llm",
        outcome: "success",
        turnId: null,
      }),
    );
    expect(typeof llmTiming.mock.calls[0][0].durationMs).toBe("number");
  });

  it("reports an LLM failure through the optional llmTiming callback and propagates it", async () => {
    mockGenerateChatCompletionWithMeta.mockRejectedValue(new Error("LLM request failed"));
    const llmTiming = vi.fn();
    const res = mockRes();
    const next = vi.fn();

    await internalChatHandler({
      body: {
        personalityId: 7,
        messages: [{ role: "user", content: "Hello" }],
      },
      llmTiming,
    }, res, next);

    expect(llmTiming).toHaveBeenCalledTimes(1);
    expect(llmTiming.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        event: "voice.stage",
        stage: "llm",
        outcome: "failure",
        turnId: null,
      }),
    );
    expect(next).toHaveBeenCalledTimes(1);
  });
});
