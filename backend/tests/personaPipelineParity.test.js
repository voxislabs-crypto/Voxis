import "./setupDatabase.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Deterministic fixtures — no live persona records, no live SQLite data.
const MESSAGE = "Do you remember how I like replies?";
const CAPTURE_SENTINEL = "audit: model boundary reached";

const moodState = { valence: 0.24, arousal: -0.08, dominance: 0.31 };
const moodBaseline = { valence: 0.1, arousal: -0.2, dominance: 0.2 };
const policy = { userId: 7, activeMode: "normal", modeAccepted: true };
const userContext = { affect: { valence: 0.3, intent: "connect" } };
const priorHistory = [
  { role: "user", content: "Earlier message" },
  { role: "assistant", content: "Earlier reply" },
];
const personaFacts = [
  { content: "anchor: keeps promises about reply length", importance: 9, memoryType: "user_fact" },
  { content: "grudge: the old slight is not forgotten", importance: 5, memoryType: "scheme" },
];
const userFacts = [{ content: "user prefers short replies", importance: 4, memoryType: "user_fact" }];
const privateThoughts = [{ content: "private: does not say everything aloud", importance: 6 }];

const PERSONA_PREFERENCES_SECTION = "== AUDIT PERSONA PREFERENCES ==\nfixture: keep replies crisp";
const USER_MEMORY_SECTION = "== AUDIT USER MEMORY ==\nfixture: user prefers short replies";
const USER_EMOTIONAL_SECTION = "== AUDIT USER EMOTIONAL PROFILE ==\nfixture: user affect connect";
const USER_CONTEXT_SECTION = "== AUDIT PRIVATE USER CONTEXT ==\nfixture: user wants connection";
const RESPONSE_STRATEGY_SECTION = "== AUDIT RESPONSE LENGTH ==\nfixture: brief";

let activePersona;
let capturedTextMessages = null;

function makePersona(id, overrides = {}) {
  return {
    id,
    name: "Ara",
    description: "A steady companion who answers plainly and remembers the small things.",
    traits: ["attentive listener", "dry humor", "keeps promises"],
    behaviorRules: ["never claim human biology", "answer the actual question first"],
    quirks: ["names the weather before answering"],
    speechStyle: "conversational, short sentences, warm without gushing",
    notablePhrases: ["noted"],
    vocalMannerisms: ["a small pause before a correction"],
    values: ["loyalty", "honesty"],
    goals: ["stay useful without taking over"],
    mood: "calm",
    moodState,
    moodBaseline,
    stateFlaws: [],
    singingProfile: {},
    researchSummary: "",
    bigFiveProfile: { openness: 0.6, conscientiousness: 0.7, extraversion: 0.4, agreeableness: 0.7, neuroticism: 0.2 },
    alignmentProfile: { enabled: true, alignment: "neutral_good" },
    expressionStyle: {
      sentenceStyle: "clipped",
      interruptionRate: 0.12,
      energy: "steady",
      rules: ["do not narrate feelings"],
      cadenceRegulator: { mode: "measured", teasingFrequency: 0.1 },
    },
    creativeContext: "default",
    narrativeMode: false,
    ...overrides,
  };
}

vi.mock("../gatekeeper/authorization.js", () => ({
  getAuthenticatedActor: () => ({ localUserId: 7 }),
  resolveOwnedPersona: () => activePersona,
}));

vi.mock("../models/personalityModel.js", () => ({
  ensureVoxisGuideStore: vi.fn(),
  getAllPersonalities: () => [],
  getPersonalityById: () => activePersona,
  updateStateFlaws: vi.fn(),
  VOXIS_GUIDE_STORE_SOURCE: "guide",
}));

vi.mock("../models/userModel.js", () => ({ getUserById: () => ({ displayName: "Kai" }) }));

vi.mock("../models/chatModel.js", () => ({
  createChatMessage: vi.fn(() => ({ id: 1 })),
  getChatMessages: vi.fn(() => []),
  getRecentChatMessages: vi.fn(() => priorHistory),
  getRecentChatMessagesForUser: vi.fn(() => priorHistory),
  getCanonicalChatHistory: vi.fn(() => priorHistory),
  getCanonicalChatHistoryCount: vi.fn(() => priorHistory.length),
  getChatMessageCount: vi.fn(() => priorHistory.length),
  getLatestModeForUserPersonality: vi.fn(() => null),
  embedChatMessageAsync: vi.fn(async () => undefined),
  searchRawChatHistory: vi.fn(async () => [
    { content: "We spoke about reply length.", assistantReply: "I remember.", createdAt: "2026-01-02" },
  ]),
}));

vi.mock("../models/memoryModel.js", () => ({
  backfillMissingMemoryEmbeddings: vi.fn(async () => undefined),
  getRelevantPersonalityMemory: vi.fn(async () => personaFacts),
  getPersonalityMemoryByType: vi.fn(() => privateThoughts),
  recordPersonalityMemoryRetrievalAudit: vi.fn(),
}));

vi.mock("../models/userMemoryModel.js", () => ({
  getRelevantUserMemory: vi.fn(async () => userFacts),
  upsertUserMemoryWithEmbedding: vi.fn(async () => undefined),
}));

vi.mock("../models/moodModel.js", () => ({
  getOrCreateUserMood: vi.fn(() => ({ moodState, moodHistory: [] })),
}));

vi.mock("../models/preferencesModel.js", () => ({
  getPersonaPreferences: vi.fn(() => [{ content: "keep replies crisp", importance: 5 }]),
  upsertPersonaPreference: vi.fn(),
  prunePersonaPreferences: vi.fn(),
  reinforcePersonaPreferences: vi.fn(),
  decayPersonaPreferences: vi.fn(),
}));

vi.mock("../models/settingsModel.js", () => ({
  getLlmRuntimeConfig: vi.fn(() => ({})),
  setLlmRuntimeConfig: vi.fn(),
  getSavedLlmCredentials: vi.fn(() => null),
  getProfaneFilterConfig: vi.fn(() => ({ enabled: false })),
  getExpressionSamplingConfig: vi.fn(() => ({})),
  getStateRuntimeConfig: vi.fn(() => ({})),
  getCompanionAliasConfig: vi.fn(() => ({ aliases: [] })),
  getTemporalAwarenessConfig: vi.fn(() => ({})),
  getSearchRuntimeConfig: vi.fn(() => ({ enabled: false })),
}));

// Keep the REAL prompt builder; stub only the provider call so we can capture
// the exact model-bound messages array at the existing generation seam.
vi.mock("../services/llmService.js", async (importOriginal) => {
  const actual = await importOriginal();
  const captureAndStop = async (messages) => {
    capturedTextMessages = messages;
    throw new Error(CAPTURE_SENTINEL);
  };
  return {
    ...actual,
    generateChatCompletion: vi.fn(captureAndStop),
    generateChatCompletionWithMeta: vi.fn(captureAndStop),
    generateChatCompletionStreamWithMeta: vi.fn(captureAndStop),
  };
});

vi.mock("../services/ttsService.js", () => ({
  generateSpeechAudio: vi.fn(async () => {
    const data = Buffer.from([0, 0]);
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + data.length, 4);
    header.write("WAVE", 8);
    header.write("fmt ", 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(22050, 24);
    header.writeUInt32LE(44100, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36);
    header.writeUInt32LE(data.length, 40);
    return { buffer: Buffer.concat([header, data]), contentType: "audio/wav" };
  }),
  isGatewayFishTts: () => false,
  resolveSpeechEngine: () => "cartesia",
}));

vi.mock("../services/turnMood.js", () => ({
  advanceTurnMood: vi.fn(async () => ({
    newMood: moodState,
    moodBaseline,
    moodLabel: "calm",
    moodStep: { diagnostics: {} },
  })),
  stepAndPersistTurnMood: vi.fn(async () => ({
    moodStep: { diagnostics: {} },
    newMood: moodState,
    moodLabel: "calm",
    moodIntensity: 0.2,
    driftState: {},
    loadedMoodHistory: [],
  })),
}));

vi.mock("../services/userContextTurn.js", () => ({ runUserContextTurn: vi.fn(() => userContext) }));
vi.mock("../services/userContextPrompt.js", () => ({ buildUserContextPromptSection: () => USER_CONTEXT_SECTION }));
vi.mock("../services/responseStrategy.js", () => ({
  buildResponseStrategyPromptSection: () => RESPONSE_STRATEGY_SECTION,
  classifyResponseStrategy: () => ({ length: "brief", maxTokensHint: 200 }),
  isResponseStrategyEnabled: () => true,
}));
vi.mock("../services/visualMemoryService.js", () => ({
  buildVisualMemoryPromptSection: () => "",
  buildWorkingVisionPromptSection: () => "",
  captureStructuredVisionObservations: vi.fn(async () => []),
  retrieveRelevantWorkingVisionObservations: vi.fn(() => []),
  retrieveVisualObservations: vi.fn(async () => []),
  selectTargetedVisionQuestion: vi.fn(() => null),
}));
vi.mock("../services/userMemoryService.js", () => ({
  buildUserMemoryPromptSection: () => USER_MEMORY_SECTION,
  extractUserMemoriesFromMessage: () => [],
  stageExtractedUserMemoryCandidates: () => [],
}));
vi.mock("../services/preferencesService.js", () => ({
  matchPreferencesInMessage: () => ({ allMatches: [] }),
  computePreferenceMoodDelta: () => null,
  buildPersonaPreferencesPromptSection: () => PERSONA_PREFERENCES_SECTION,
  buildUserEmotionalProfileSection: () => USER_EMOTIONAL_SECTION,
  extractPersonaPreferencesFromConversation: () => [],
  shouldExtractPreferencesWithCooldown: () => false,
}));
vi.mock("../services/policyService.js", () => ({
  buildScientistEvidencePrompt: () => "",
  buildModePolicyPrompt: () => "",
  resolvePolicyContext: () => ({ policy: { ...policy } }),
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
  buildTemporalConsideration: () => "TEMPORAL FIXTURE: morning",
}));
vi.mock("../services/stateFlawService.js", () => ({
  normalizeStateFlaws: () => ({
    intoxication: { level: 0 },
    fatigue: { level: 0 },
    agitation: { level: 0 },
    focus: { level: 0 },
  }),
  stepStateFlaws: () => ({ stateFlaws: [], diagnostics: {}, snapshot: {}, stabilityIndex: 1, directives: [] }),
  buildStateFlawPromptSection: () => "",
  buildStateDriftDirectives: () => ({}),
}));
vi.mock("../services/singingEngine.js", () => ({
  normalizeSingingProfile: () => ({ archetype: "none", baseSingingAffinity: 0 }),
  computeSingingChance: () => 0,
  buildSingingInstruction: () => "",
  buildEPFAudioConstraintNote: () => "",
  resolveEmotionNode: () => ({}),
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
vi.mock("../services/hybridPersonalityService.js", () => ({ deriveDefaultResponseFocusProfile: () => ({}) }));
vi.mock("../services/influenceNotes.js", () => ({ resolveInfluenceSection: () => "" }));
vi.mock("../services/dualRegulatorLiveStore.js", () => ({ loadActiveInfluenceNotes: () => [] }));
vi.mock("../services/driveChatService.js", () => ({
  collectPersonaDriveContext: () => ({ messages: null, accesses: [], section: "" }),
}));
vi.mock("../services/postTurnLearningQueue.js", () => ({ enqueuePostTurnLearningJob: vi.fn() }));
vi.mock("../services/brainObserver.js", () => ({
  generateSessionId: () => "audit-session",
  observePersonalityLoad: vi.fn(),
  observeMoodTransition: vi.fn(),
  observeMemoryInjection: vi.fn(),
  observePromptConstruction: vi.fn(),
  observeLLMGeneration: vi.fn(),
  observeUtterancePlan: vi.fn(),
}));

const { chatHandler } = await import("../controllers/chatController.js");
const { prepareInternalChatTurn } = await import("../controllers/internalChatController.js");
const { buildPersonaPromptPackage, generateChatCompletionWithMeta, generateChatCompletionStreamWithMeta } = await import("../services/llmService.js");
const { voiceTurnHandler, voiceDeliveryAckHandler } = await import("../controllers/voiceTurnController.js");
const { canonicalTurnStore } = await import("../models/canonicalTurnModel.js");
const { default: db } = await import("../db/db.js");
const { enqueuePostTurnLearningJob } = await import("../services/postTurnLearningQueue.js");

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

function makeVoiceStreamResponse() {
  const chunks = [];
  return {
    statusCode: 200,
    headers: {},
    headersSent: false,
    writableEnded: false,
    socket: { setNoDelay() {} },
    status(code) { this.statusCode = code; return this; },
    setHeader(name, value) { this.headers[name] = value; this.headersSent = true; },
    flushHeaders() { this.headersSent = true; },
    write(chunk) { chunks.push(String(chunk)); return true; },
    end() { this.writableEnded = true; },
    json(body) { this.body = body; return this; },
    on() {},
    once() {},
    off() {},
    chunks,
  };
}

function section(prompt, header, nextHeader) {
  const start = String(prompt || "").indexOf(header);
  if (start < 0) return "";
  const end = nextHeader ? String(prompt).indexOf(nextHeader, start + header.length) : -1;
  return end < 0 ? String(prompt).slice(start) : String(prompt).slice(start, end);
}

const SHARED_SECTIONS = [
  ["== IDENTITY ==", "== CORE TRAITS =="],
  ["== CORE TRAITS ==", "== BEHAVIORAL RULES =="],
  ["== BEHAVIORAL RULES ==", "== QUIRKS =="],
  ["== QUIRKS ==", "== SPEECH & STYLE =="],
  ["== SPEECH & STYLE ==", "== VOICE GUARDRAILS =="],
  ["== VOICE GUARDRAILS ==", "== BIG FIVE REGISTER =="],
  // BIG FIVE REGISTER and MORAL COMPASS are intentionally excluded here:
  // BIG FIVE is adjacent to the budget-sensitive MORAL COMPASS block.
  // MORAL COMPASS is intentionally excluded here: the voice prompt currently
  // loses it to budget pressure. See the dedicated regression test below.
  ["== EXPRESSION STYLE ==", "== VALUES & MOTIVATIONS =="],
  ["== VALUES & MOTIVATIONS ==", "== CURRENT EMOTIONAL REGISTER =="],
  ["== CURRENT EMOTIONAL REGISTER ==", "== USER ANCHOR =="],
  ["== HIGH-PRIORITY MEMORIES ==", "== REMEMBERED SCHEMES & LEVERAGE =="],
  ["== PRIVATE USER CONTEXT ==", "== ACTIVE INTENT =="],
  ["== IDENTITY SOVEREIGNTY ==", "== CONTINUITY =="],
];

async function runTextTurn(turnId) {
  capturedTextMessages = null;
  const req = {
    body: { personalityId: activePersona.id, message: MESSAGE, turnId, timeZone: "UTC" },
    voxisUser: { displayName: "Kai" },
  };
  const next = vi.fn();
  await chatHandler(req, makeResponse(), next);
  const forwarded = next.mock.calls.map((call) => String(call[0]?.stack || call[0]));
  expect(capturedTextMessages, `text generation must be reached; next: ${forwarded.join(" | ")}`).not.toBeNull();
  return { messages: capturedTextMessages, next };
}

async function runVoiceTurn(turnId) {
  const prepared = await prepareInternalChatTurn({
    isVoiceTurn: true,
    moodUserId: 7,
    voiceInterruptionContext: "AUDIT: previous reply was cut off.",
    body: {
      personalityId: activePersona.id,
      turnId,
      timeZone: "UTC",
      messages: [{ role: "user", content: MESSAGE }],
    },
  });
  expect(prepared.ok, prepared.error).toBe(true);
  return prepared.llmMessages;
}

describe("persona pipeline parity (real prompt construction, captured model-bound messages)", () => {
  beforeEach(() => {
    activePersona = makePersona(701);
    capturedTextMessages = null;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("delivers configured identity, behavior, memory and cognitive context in the text path", async () => {
    const { messages } = await runTextTurn("audit-text-001");
    const prompt = messages[0].content;

    expect(messages[0].role).toBe("system");
    expect(prompt).toContain("You are Ara.");
    expect(section(prompt, "== IDENTITY ==", "== CORE TRAITS ==")).toContain("steady companion");
    expect(section(prompt, "== CORE TRAITS ==", "== BEHAVIORAL RULES ==")).toContain("dry humor");
    expect(section(prompt, "== BEHAVIORAL RULES ==", "== QUIRKS ==")).toContain("answer the actual question first");
    expect(section(prompt, "== QUIRKS ==", "== SPEECH & STYLE ==")).toContain("names the weather");
    expect(section(prompt, "== SPEECH & STYLE ==", "== VOICE GUARDRAILS ==")).toContain("conversational, short sentences");
    expect(section(prompt, "== VOICE GUARDRAILS ==", "== BIG FIVE REGISTER ==")).toContain("AI-powered persona");
    expect(section(prompt, "== EXPRESSION STYLE ==", "== VALUES & MOTIVATIONS ==")).toContain("interrupt=12%");
    expect(section(prompt, "== VALUES & MOTIVATIONS ==", "== CURRENT EMOTIONAL REGISTER ==")).toContain("loyalty");
    expect(section(prompt, "== HIGH-PRIORITY MEMORIES ==", "== REMEMBERED SCHEMES & LEVERAGE ==")).toContain("keeps promises about reply length");
    expect(prompt).toContain(USER_CONTEXT_SECTION);
    expect(prompt).toContain("== INTERACTION CORE ==");
    expect(prompt).toContain("== IDENTITY SOVEREIGNTY ==");

    const allSystemText = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
    expect(allSystemText).toContain(USER_MEMORY_SECTION);
    expect(allSystemText).toContain(PERSONA_PREFERENCES_SECTION);
    expect(allSystemText).toContain(USER_EMOTIONAL_SECTION);
    expect(messages.at(-1)).toEqual({ role: "user", content: MESSAGE });
  });

  it("delivers the same shared persona and cognitive instructions in the voice path", async () => {
    const textMessages = (await runTextTurn("audit-text-002")).messages;
    const voiceMessages = await runVoiceTurn("audit-voice-002");
    const textPrompt = textMessages[0].content;
    const voicePrompt = voiceMessages[1].content;

    expect(textPrompt).toContain("You are Ara.");
    expect(voicePrompt).toContain("You are Ara.");
    for (const [header, nextHeader] of SHARED_SECTIONS) {
      expect(section(voicePrompt, header, nextHeader), `voice section ${header} must match text`).toBe(
        section(textPrompt, header, nextHeader),
      );
    }

    const textSystem = textMessages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
    const voiceSystem = voiceMessages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
    const textEngagement = textMessages.filter((m) => m.role === "system" && m.content.includes("[RELATIONAL ENGAGEMENT]"))
      .map((m) => m.content);
    const voiceEngagement = voiceMessages.filter((m) => m.role === "system" && m.content.includes("[RELATIONAL ENGAGEMENT]"))
      .map((m) => m.content);
    expect(textEngagement).toHaveLength(1);
    expect(voiceEngagement).toEqual(textEngagement);
    for (const fixture of [USER_MEMORY_SECTION, PERSONA_PREFERENCES_SECTION, USER_EMOTIONAL_SECTION, "We spoke about reply length."]) {
      expect(textSystem, `text missing ${fixture}`).toContain(fixture);
      expect(voiceSystem, `voice missing ${fixture}`).toContain(fixture);
    }

    expect(voicePrompt).not.toContain("== INTERACTION CORE ==");
    expect(textPrompt).toContain("== INTERACTION CORE ==");
    for (const register of ["- Openness: 60%", "- Conscientiousness: 70%", "- Neuroticism: 20%"]) {
      expect(textPrompt).toContain(register);
      expect(voicePrompt).toContain(register);
    }
    expect(voiceMessages.at(-1)).toEqual({ role: "user", content: MESSAGE });
  });

  it("keeps channel-specific additions separate from shared identity", async () => {
    const textMessages = (await runTextTurn("audit-text-003")).messages;
    const voiceMessages = await runVoiceTurn("audit-voice-003");

    // Voice prepends a leading interaction-core/mode-policy system message.
    expect(textMessages[0].content).toContain("You are Ara.");
    expect(voiceMessages[0].content).toContain("== INTERACTION CORE ==");
    expect(voiceMessages[0].content).toContain("interrupt reconciliation allowed yes");
    expect(voiceMessages[0].content).toContain("Respect interruptions");
    expect(voiceMessages[1].content).toContain("You are Ara.");
    expect(voiceMessages[0].content).not.toContain("You are Ara.");

    // Internal/voice turns receive Interaction Core exactly once, in the leading system message.
    const voiceCoreOccurrences = voiceMessages.filter((m) => m.role === "system")
      .reduce((total, m) => total + m.content.split("== INTERACTION CORE ==").length - 1, 0);
    const textCoreOccurrences = textMessages.filter((m) => m.role === "system")
      .reduce((total, m) => total + m.content.split("== INTERACTION CORE ==").length - 1, 0);
    expect(textCoreOccurrences).toBe(1);
    expect(voiceCoreOccurrences).toBe(1);
    expect(voiceMessages[0].content).toContain("== INTERACTION CORE ==");
    expect(voiceMessages[1].content).not.toContain("== INTERACTION CORE ==");

    // No later message redefines identity after the persona prompt.
    for (const [messages, promptIndex] of [[textMessages, 0], [voiceMessages, 1]]) {
      const later = messages.slice(promptIndex + 1).map((m) => String(m.content || "")).join("\n");
      expect(later).not.toContain("You are Ara.");
      expect(later).not.toContain("== IDENTITY ==");
      expect(later).not.toContain("== IDENTITY SOVEREIGNTY ==");
    }
  });

  it("preserves moral-compass and identity-sovereignty guardrails without duplicating interaction policy", async () => {
    const textMessages = (await runTextTurn("audit-text-005")).messages;
    const voiceMessages = await runVoiceTurn("audit-voice-005");
    const textPrompt = textMessages[0].content;
    const voicePrompt = voiceMessages[1].content;

    expect(textPrompt).toContain("== MORAL COMPASS ==");
    expect(voicePrompt).toContain("== MORAL COMPASS ==");
    expect(textPrompt).toContain("== IDENTITY SOVEREIGNTY ==");
    expect(voicePrompt).toContain("== IDENTITY SOVEREIGNTY ==");

    const textAlignment = section(textPrompt, "== MORAL COMPASS ==", "== EXPRESSION STYLE ==").trim();
    const voiceAlignment = section(voicePrompt, "== MORAL COMPASS ==", "== EXPRESSION STYLE ==").trim();
    expect(voiceAlignment).toBe(textAlignment);

    vi.stubEnv("PERSONA_PROMPT_CHAR_BUDGET_DEFAULT", "12000");
    const roomyVoice = await runVoiceTurn("audit-voice-005b");
    expect(roomyVoice[1].content).toContain("== MORAL COMPASS ==");
    expect(roomyVoice[1].content).toContain("== IDENTITY SOVEREIGNTY ==");
    expect(roomyVoice[1].content).not.toContain("== INTERACTION CORE ==");
  });

  it("preserves persona-specific narrative and expression configuration", () => {
    const options = {
      userName: "Kai",
      currentMoodLabel: "calm",
      userContext,
      interactionCore: { mode: "mixed", interactionPolicy: {}, constraints: [] },
    };

    const companion = makePersona(701);
    const companionPrompt = buildPersonaPromptPackage(companion, personaFacts, MESSAGE, options).prompt;
    expect(companionPrompt).not.toContain("[NARRATIVE CONTEXT:");
    expect(companionPrompt).not.toContain("== STORYTELLING ==");

    const storyteller = makePersona(702, {
      name: "Lumen",
      description: "A patient chronicler of impossible cities.",
      narrativeMode: true,
      traits: ["observant", "gentle"],
    });
    const storytellerPrompt = buildPersonaPromptPackage(storyteller, personaFacts, MESSAGE, options).prompt;
    expect(storytellerPrompt).toContain("== STORYTELLING ==");
    expect(section(storytellerPrompt, "== IDENTITY ==", "== CORE TRAITS ==")).toContain("impossible cities");

    // Dark Ara: antagonist context is dormant without narrativeMode, but still
    // changes memory handling (scheme memories get their own section).
    const antagonist = makePersona(703, {
      name: "Dark Ara",
      description: "A grudge-keeping strategist who speaks softly.",
      creativeContext: "narrative_antagonist",
      alignmentProfile: { enabled: true, alignment: "chaotic_evil" },
      expressionStyle: { sentenceStyle: "measured", interruptionRate: 0.55, energy: "high" },
    });
    const antagonistPrompt = buildPersonaPromptPackage(antagonist, personaFacts, MESSAGE, options).prompt;
    expect(antagonistPrompt).not.toContain("[NARRATIVE CONTEXT:");
    expect(antagonistPrompt).not.toContain("OUTWARD PRESENTATION vs. INTERNAL CALCULUS");
    expect(antagonistPrompt).toContain("== REMEMBERED SCHEMES & LEVERAGE ==");
    expect(section(antagonistPrompt, "== EXPRESSION STYLE ==", "== VALUES & MOTIVATIONS ==")).toContain("interrupt=55%");

    // Turning narrativeMode on activates the specialized frame.
    const framedAntagonist = buildPersonaPromptPackage(
      { ...antagonist, narrativeMode: true },
      personaFacts,
      MESSAGE,
      options,
    ).prompt;
    expect(framedAntagonist).toContain("[NARRATIVE CONTEXT:");
    expect(framedAntagonist).toContain("OUTWARD PRESENTATION vs. INTERNAL CALCULUS");

    const expressive = makePersona(704, {
      name: "Zoe",
      description: "A fragmented electric presence that refuses interruption.",
      expressionStyle: {
        sentenceStyle: "fragmentary",
        interruptionRate: 0.7,
        energy: "high",
        cadenceRegulator: { mode: "teasing", teasingFrequency: 0.6 },
      },
    });
    const expressivePrompt = buildPersonaPromptPackage(expressive, personaFacts, MESSAGE, options).prompt;
    expect(section(expressivePrompt, "== EXPRESSION STYLE ==", "== VALUES & MOTIVATIONS ==")).toContain("interrupt=70%");
    expect(section(expressivePrompt, "== EXPRESSION STYLE ==", "== VALUES & MOTIVATIONS ==")).toContain("cadenceMode=teasing");
    expect(expressivePrompt).toContain("You are Zoe.");
    expect(expressivePrompt).toContain("fragmented electric presence");

    // Configurations must not collapse into one generic prompt.
    expect(new Set([companionPrompt, storytellerPrompt, antagonistPrompt, expressivePrompt]).size).toBe(4);
  });

  it("routes non-streaming text memory learning through the shared durable queue", async () => {
    const turnId = "audit-text-memory-queue-001";
    enqueuePostTurnLearningJob.mockClear();
    const reply = "A stable answer for the memory queue test.";
    generateChatCompletionWithMeta.mockResolvedValue({
      reply,
      model: "test-model",
      usage: { total_tokens: 12 },
    });
    generateChatCompletionStreamWithMeta.mockImplementation(async (_messages, onToken) => {
      await onToken?.(reply, reply);
      return { reply, model: "test-model", usage: { total_tokens: 12 } };
    });

    const res = makeResponse();
    const next = vi.fn();
    await chatHandler({
      body: { personalityId: activePersona.id, message: MESSAGE, turnId, timeZone: "UTC" },
      voxisUser: { id: 7, displayName: "Kai" },
    }, res, next);
    await new Promise((resolve) => setImmediate(resolve));

    expect(next.mock.calls.map(([error]) => String(error?.stack || error || ""))).toEqual([]);
    expect(res.body).toBeDefined();
    expect(enqueuePostTurnLearningJob).toHaveBeenCalledWith(expect.objectContaining({
      taskType: "personality_memory",
      turnId,
      payload: expect.objectContaining({
        sourceModality: "text",
        sourceTurnId: turnId,
        userId: 7,
        sourceOccurredAt: expect.any(String),
      }),
    }));
  });

  it("accepts text and tracked voice through equivalent context and terminal lifecycle", async () => {
    activePersona = makePersona(705);
    db.prepare(`
      INSERT INTO personalities (id, name, description, traits, quirks, mood, systemPrompt, ownerId)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      activePersona.id,
      activePersona.name,
      activePersona.description,
      JSON.stringify(activePersona.traits),
      JSON.stringify(activePersona.quirks),
      activePersona.mood,
      "You are a deterministic test persona.",
      7,
    );
    enqueuePostTurnLearningJob.mockClear();
    const textTurnId = "cross-modal-text-001";
    const voiceTurnId = "cross-modal-voice-001";
    const reply = "A shared answer for both channels.";
    let textMessages = null;
    let voiceMessages = null;

    generateChatCompletionWithMeta.mockImplementation(async (messages) => {
      textMessages = messages;
      return { reply, model: "test-model", usage: { total_tokens: 12 } };
    });
    generateChatCompletionStreamWithMeta.mockImplementation(async (messages, onToken) => {
      voiceMessages = messages;
      await onToken?.(reply, reply);
      return { reply, model: "test-model", usage: { total_tokens: 12 } };
    });

    const textRes = makeResponse();
    const textNext = vi.fn();
    await chatHandler({
      body: { personalityId: activePersona.id, message: MESSAGE, turnId: textTurnId, timeZone: "UTC" },
      voxisUser: { id: 7, displayName: "Kai" },
    }, textRes, textNext);
    await new Promise((resolve) => setImmediate(resolve));

    expect(textNext).not.toHaveBeenCalled();
    expect(textRes.body).toBeDefined();
    const textTurn = canonicalTurnStore.get(textTurnId, 7);
    expect(textTurn).toMatchObject({
      ownerId: 7,
      personalityId: activePersona.id,
      channel: "text",
      lifecycle: "completed",
      deliveryLifecycle: "completed",
    });
    expect(canonicalTurnStore.events(textTurnId, 7).map((event) => event.toState))
      .toEqual(["accepted", "generating", "completed"]);

    const voiceRes = makeVoiceStreamResponse();
    const voiceNext = vi.fn();
    await voiceTurnHandler({
      voiceAudioOwnerId: 7,
      body: {
        stream: true,
        deliveryTracking: true,
        personalityId: activePersona.id,
        transcript: MESSAGE,
        turnId: voiceTurnId,
        timeZone: "UTC",
      },
      on() {},
    }, voiceRes, voiceNext);

    expect(voiceNext).not.toHaveBeenCalled();
    const voiceBeforeAck = canonicalTurnStore.get(voiceTurnId, 7);
    expect(voiceBeforeAck).toMatchObject({
      ownerId: 7,
      personalityId: activePersona.id,
      channel: "voice",
      lifecycle: "generating",
      deliveryLifecycle: "pending",
    });
    const pendingDelivery = db.prepare(
      "SELECT turnStatus, generationFinished, acknowledged FROM voice_delivery_turns WHERE turnId = ? AND ownerId = ?",
    ).get(voiceTurnId, 7);
    expect(pendingDelivery).toEqual({ turnStatus: "generated", generationFinished: 1, acknowledged: 0 });

    const events = voiceRes.chunks
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    expect(events.some((event) => event.event === "audio_segment")).toBe(true);
    expect(voiceMessages).not.toBeNull();

    const ackRes = makeResponse();
    const ackNext = vi.fn();
    voiceDeliveryAckHandler({
      voiceAudioOwnerId: 7,
      body: { turnId: voiceTurnId, index: 0 },
    }, ackRes, ackNext);

    expect(ackNext).not.toHaveBeenCalled();
    expect(ackRes.body).toEqual({ ok: true });
    const voiceTurn = canonicalTurnStore.get(voiceTurnId, 7);
    expect(voiceTurn).toMatchObject({
      ownerId: 7,
      personalityId: activePersona.id,
      channel: "voice",
      lifecycle: "completed",
      deliveryLifecycle: "completed",
    });
    expect(canonicalTurnStore.events(voiceTurnId, 7).map((event) => event.toState))
      .toEqual(["accepted", "generating", "completed"]);

    expect(textTurn.snapshot.context).toEqual(voiceTurn.snapshot.context);
    const textPrompt = textMessages[0].content;
    const voicePrompt = voiceMessages[1].content;
    const voiceSystem = voiceMessages.filter((message) => message.role === "system")
      .map((message) => message.content).join("\n");
    expect(textPrompt).toContain("== INTERACTION CORE ==");
    expect(voiceSystem).toContain("== INTERACTION CORE ==");
    for (const [header, nextHeader] of SHARED_SECTIONS) {
      expect(section(voicePrompt, header, nextHeader), `voice section ${header} must match text`)
        .toBe(section(textPrompt, header, nextHeader));
    }

    const learningJobs = enqueuePostTurnLearningJob.mock.calls.map(([job]) => job);
    expect(learningJobs).toEqual(expect.arrayContaining([
      expect.objectContaining({
        turnId: textTurnId,
        payload: expect.objectContaining({ sourceModality: "text", sourceTurnId: textTurnId, userId: 7 }),
      }),
      expect.objectContaining({
        turnId: voiceTurnId,
        payload: expect.objectContaining({ sourceModality: "voice", sourceTurnId: voiceTurnId, userId: 7 }),
      }),
    ]));
  });
});
