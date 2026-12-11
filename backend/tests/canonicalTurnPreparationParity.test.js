import "./setupDatabase.js";
import { afterEach, describe, expect, it, vi } from "vitest";

const priorHistory = [
  { role: "user", content: "Earlier message" },
  { role: "assistant", content: "Earlier reply" },
];
const personaFacts = [{ content: "likes rain", importance: 5 }];
const userFacts = [{ content: "lives nearby", importance: 4 }];
const visualFacts = [{ record: { sceneSummary: "A desk is visible." } }];
const workingVisionFacts = [{ record: { sceneSummary: "A mug is nearby." } }];
const rawRecallTurns = [{ content: "We spoke yesterday.", assistantReply: "I remember." }];
const mockRecordPersonalityMemoryRetrievalAudit = vi.fn();
const resolvedMood = {
  valence: 0.2,
  arousal: -0.1,
  dominance: 0.3,
  emotionalState: {
    appraisal: { cue: "warmth", continuity: "new" },
    semanticAppraisal: {
      cue: "identity-preservation repeat",
      continuity: "continuing",
      source: "semantic_adjudication",
    },
    carryoverTurnsRemaining: 3,
  },
};
const moodBaseline = { valence: 0.1, arousal: -0.2, dominance: 0.2 };
const policy = { userId: 7, activeMode: "normal", modeAccepted: true };
const userContext = { affect: { valence: 0.3, intent: "connect" } };

vi.mock("../gatekeeper/authorization.js", () => ({
  getAuthenticatedActor: () => ({ localUserId: 7 }),
  resolveOwnedPersona: () => ({
    id: 42,
    name: "Ara",
    mood: "calm",
    moodState: resolvedMood,
    moodBaseline,
    stateFlaws: [],
    singingProfile: {},
    expressionStyle: { energy: "steady" },
    goals: [],
  }),
}));

vi.mock("../services/policyService.js", () => ({
  buildScientistEvidencePrompt: () => "",
  buildModePolicyPrompt: () => "",
  resolvePolicyContext: () => ({ policy: { ...policy } }),
}));

vi.mock("../models/personalityModel.js", () => ({
  ensureVoxisGuideStore: vi.fn(),
  getAllPersonalities: () => [],
  getPersonalityById: () => ({
    id: 42,
    name: "Ara",
    mood: "calm",
    moodState: resolvedMood,
    moodBaseline,
    stateFlaws: [],
    singingProfile: {},
    expressionStyle: { energy: "steady" },
    goals: [],
  }),
  updateStateFlaws: vi.fn(),
  VOXIS_GUIDE_STORE_SOURCE: "guide",
}));

vi.mock("../models/chatModel.js", () => ({
  createChatMessage: vi.fn(() => ({ id: 1 })),
  getChatMessages: vi.fn(() => []),
  getRecentChatMessages: vi.fn(() => []),
  getRecentChatMessagesForUser: vi.fn(() => priorHistory),
  getCanonicalChatHistory: vi.fn(() => priorHistory),
  getCanonicalChatHistoryCount: vi.fn(() => priorHistory.length),
  getChatMessageCount: vi.fn(() => priorHistory.length),
  getLatestModeForUserPersonality: vi.fn(() => null),
  embedChatMessageAsync: vi.fn(async () => undefined),
  searchRawChatHistory: vi.fn(async () => rawRecallTurns),
}));

vi.mock("../models/memoryModel.js", () => ({
  backfillMissingMemoryEmbeddings: vi.fn(),
  getRelevantPersonalityMemory: vi.fn(async () => personaFacts),
  recordPersonalityMemoryRetrievalAudit: mockRecordPersonalityMemoryRetrievalAudit,
}));

vi.mock("../models/userMemoryModel.js", () => ({
  getRelevantUserMemory: vi.fn(async () => userFacts),
  upsertUserMemoryWithEmbedding: vi.fn(async () => undefined),
}));

vi.mock("../models/moodModel.js", () => ({
  getOrCreateUserMood: vi.fn(() => ({ moodState: resolvedMood, moodHistory: [] })),
}));

vi.mock("../models/preferencesModel.js", () => ({
  getPersonaPreferences: vi.fn(() => []),
  upsertPersonaPreference: vi.fn(),
  prunePersonaPreferences: vi.fn(),
  reinforcePersonaPreferences: vi.fn(),
  decayPersonaPreferences: vi.fn(),
}));

vi.mock("../models/settingsModel.js", () => ({
  getExpressionSamplingConfig: vi.fn(() => ({})),
  getStateRuntimeConfig: vi.fn(() => ({})),
  getProfaneFilterConfig: vi.fn(() => ({})),
  getCompanionAliasConfig: vi.fn(() => ({})),
  getTemporalAwarenessConfig: vi.fn(() => ({})),
}));

vi.mock("../services/llmService.js", () => ({
  generateChatCompletion: vi.fn(),
  generateChatCompletionWithMeta: vi.fn(),
  generateChatCompletionStreamWithMeta: vi.fn(),
  buildCompactPersonaSystemPrompt: vi.fn(() => ""),
  buildPersonaPromptPackage: vi.fn(() => ({ prompt: "persona prompt", debug: {} })),
  buildPersonaAnchor: vi.fn(() => ""),
  estimateModelContextWindow: vi.fn(() => 8192),
  estimateTokenCount: vi.fn(() => 1),
  isEmbeddingConfigured: vi.fn(() => false),
}));

vi.mock("../services/turnMood.js", () => ({
  advanceTurnMood: vi.fn(async () => ({
    newMood: resolvedMood,
    moodLabel: "calm",
    moodBaseline,
  })),
  stepAndPersistTurnMood: vi.fn(async () => ({
    moodStep: { diagnostics: {} },
    newMood: resolvedMood,
    moodLabel: "calm",
    moodIntensity: 0.2,
    driftState: {},
    loadedMoodHistory: [],
  })),
}));

vi.mock("../services/userContextTurn.js", () => ({
  runUserContextTurn: vi.fn(() => userContext),
}));

vi.mock("../services/userContextPrompt.js", () => ({ buildUserContextPromptSection: () => "" }));
vi.mock("../services/responseStrategy.js", () => ({
  buildResponseStrategyPromptSection: () => "",
  classifyResponseStrategy: () => ({ length: "brief", maxTokensHint: 200 }),
  isResponseStrategyEnabled: () => true,
}));
vi.mock("../services/visualMemoryService.js", () => ({
  buildVisualMemoryPromptSection: () => "",
  buildWorkingVisionPromptSection: () => "",
  captureStructuredVisionObservations: vi.fn(async () => []),
  retrieveRelevantWorkingVisionObservations: vi.fn(() => workingVisionFacts),
  retrieveVisualObservations: vi.fn(async () => visualFacts),
  selectTargetedVisionQuestion: vi.fn(() => null),
}));
vi.mock("../services/userMemoryService.js", () => ({
  buildUserMemoryPromptSection: () => "",
  extractUserMemoriesFromMessage: () => [],
  stageExtractedUserMemoryCandidates: () => [],
}));
vi.mock("../services/personalityMemoryWrite.js", () => ({ writeExtractedPersonalityMemories: vi.fn(async () => []) }));
vi.mock("../services/preferencesService.js", () => ({
  matchPreferencesInMessage: () => ({ allMatches: [] }),
  computePreferenceMoodDelta: () => null,
  buildPersonaPreferencesPromptSection: () => "",
  buildUserEmotionalProfileSection: () => "",
  extractPersonaPreferencesFromConversation: () => [],
  shouldExtractPreferencesWithCooldown: () => false,
}));
vi.mock("../services/modeResponseService.js", () => ({
  buildKidsSafetyRedirect: () => "",
  buildScientistRepairPrompt: () => "",
  detectKidsUnsafeInput: () => null,
  simplifyKidsReplyByAge: (text) => ({ text }),
  shouldEnforceScientistStructure: () => false,
  validateScientistCitationRanges: () => ({ valid: true }),
  validateScientistReply: () => ({ valid: true }),
}));
vi.mock("../services/visionInputService.js", () => ({
  LIVE_VISION_CONTEXT_PROMPT: "",
  validateVisionFrames: () => ({ frames: [], error: null }),
  buildVisionUserContent: (message) => message,
}));
vi.mock("../services/interactionCapabilityService.js", () => ({ buildInteractionCapabilityPrompt: () => "" }));
vi.mock("../services/temporalAwareness.js", () => ({
  buildTemporalContext: () => ({ period: "morning", timeZone: "UTC" }),
  buildTemporalConsideration: () => "",
}));
vi.mock("../services/stateFlawService.js", () => ({
  stepStateFlaws: () => ({ stateFlaws: [], diagnostics: {}, snapshot: {}, stabilityIndex: 1, directives: [] }),
}));
vi.mock("../services/brainObserver.js", () => ({
  generateSessionId: () => "test-session",
  observePersonalityLoad: vi.fn(),
  observeMoodTransition: vi.fn(),
  observeMemoryInjection: vi.fn(),
  observePromptConstruction: vi.fn(),
  observeLLMGeneration: vi.fn(),
  observeUtterancePlan: vi.fn(),
}));
vi.mock("../services/singingEngine.js", () => ({
  normalizeSingingProfile: () => ({ archetype: "none", baseSingingAffinity: 0 }),
  computeSingingChance: () => 0,
  buildSingingInstruction: () => "",
  mapEmotionToVoiceAdjustments: () => ({}),
}));
vi.mock("../services/emotionMemoryDrift.js", () => ({
  computeSingingLeakage: () => 0,
  describeDriftState: () => "stable",
  checkSingingTrigger: () => ({ shouldSing: false, totalPressure: 0, weightedPressure: 0, dominantNode: "none" }),
}));
vi.mock("../services/expressionSampler.js", () => ({
  applyBoundedExpressionSampling: (text) => text,
  sampleMicroVariation: () => ({ note: "" }),
}));
vi.mock("../services/residualContinuity.js", () => ({
  assessResidualContinuity: () => ({ active: false }),
  resolveResidualNote: () => "",
}));

const { chatHandler } = await import("../controllers/chatController.js");
const { prepareInternalChatTurn } = await import("../controllers/internalChatController.js");

function makeResponse() {
  const res = { statusCode: 200, writableEnded: false };
  res.status = vi.fn((status) => { res.statusCode = status; return res; });
  res.json = vi.fn((body) => { res.body = body; return res; });
  res.setHeader = vi.fn();
  res.write = vi.fn();
  res.end = vi.fn(() => { res.writableEnded = true; });
  res.on = vi.fn();
  return res;
}

describe("independent text and voice preparation parity", () => {
  afterEach(() => vi.restoreAllMocks());

  it("resolves equivalent shared context through each real preparation path", async () => {
    const requestText = "Do you remember how I like replies?";
    const stopAfterSnapshot = new Error("snapshot captured");
    let textSnapshot;
    const req = {
      body: { personalityId: 42, message: requestText, turnId: "text-integration-001", timeZone: "UTC" },
      voxisUser: { displayName: "Kai" },
      onCanonicalTurn(snapshot) {
        textSnapshot = snapshot;
        throw stopAfterSnapshot;
      },
    };
    const res = makeResponse();
    const next = vi.fn();

    await chatHandler(req, res, next);

    const voicePrepared = await prepareInternalChatTurn({
      isVoiceTurn: true,
      moodUserId: 7,
      body: {
        personalityId: 42,
        turnId: "voice-integration-001",
        timeZone: "UTC",
        messages: [{ role: "user", content: requestText }],
      },
    });

    expect(next).toHaveBeenCalledWith(stopAfterSnapshot);
    expect(textSnapshot).toBeDefined();
    expect(mockRecordPersonalityMemoryRetrievalAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        personalityId: 42,
        userId: 7,
        turnId: "text-integration-001",
        source: "text",
        queryText: requestText,
        memories: personaFacts,
      }),
    );
    expect(voicePrepared.ok).toBe(true);
    expect(textSnapshot.identity).toEqual(voicePrepared.canonicalTurn.identity);
    expect(textSnapshot.context).toEqual(voicePrepared.canonicalTurn.context);
    expect(textSnapshot.context.affect.appraisal).toEqual(resolvedMood.emotionalState.semanticAppraisal);
    expect(textSnapshot.turn).toMatchObject({ channel: "text", turnId: "text-integration-001" });
    expect(voicePrepared.canonicalTurn.turn).toMatchObject({ channel: "voice", turnId: "voice-integration-001" });
    expect(textSnapshot.channelContext).toEqual({});
    expect(voicePrepared.canonicalTurn.channelContext.interruption.reconciliationEnabled).toBe(true);
  });
});
