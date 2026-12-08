import { randomUUID } from "node:crypto";
import {
  createChatMessage,
  embedChatMessageAsync,
  getLatestModeForUserPersonality,
  getRecentChatMessagesForUser,
  searchRawChatHistory,
} from "../models/chatModel.js";
import { getPersonalityById } from "../models/personalityModel.js";
import { getUserById } from "../models/userModel.js";
import { getRelevantPersonalityMemory, recordPersonalityMemoryRetrievalAudit } from "../models/memoryModel.js";
import { getRelevantUserMemory } from "../models/userMemoryModel.js";
import {
  buildPersonaPromptPackage,
  generateChatCompletionWithMeta,
} from "../services/llmService.js";
import {
  buildUserMemoryPromptSection,
  stageExtractedUserMemoryCandidates,
} from "../services/userMemoryService.js";
import {
  captureStructuredVisionObservations,
  buildVisualMemoryPromptSection,
  buildWorkingVisionPromptSection,
  retrieveRelevantWorkingVisionObservations,
  retrieveVisualObservations,
  selectTargetedVisionQuestion,
} from "../services/visualMemoryService.js";
import { buildInteractionCoreContext, buildInteractionCorePromptSection } from "../services/interactionCoreService.js";
import {
  buildKidsSafetyRedirect,
  buildScientistRepairPrompt,
  detectKidsUnsafeInput,
  simplifyKidsReplyByAge,
  shouldEnforceScientistStructure,
  validateScientistCitationRanges,
  validateScientistReply,
} from "../services/modeResponseService.js";
import {
  buildModePolicyPrompt,
  buildScientistEvidencePrompt,
  resolvePolicyContext,
} from "../services/policyService.js";
import { moodFromLabel, moodToLabel, moodToPromptFragment } from "../services/moodEngine.js";
import { classifyResponseStrategy, isResponseStrategyEnabled } from "../services/responseStrategy.js";
import { advanceTurnMood } from "../services/turnMood.js";
import { writeExtractedPersonalityMemories } from "../services/personalityMemoryWrite.js";
import { runUserContextTurn } from "../services/userContextTurn.js";
import {
  buildVisionUserContent,
  LIVE_VISION_CONTEXT_PROMPT,
  validateVisionFrames,
} from "../services/visionInputService.js";
import { voiceMonotonicNow } from "../../frontend/src/voice/live-call/voiceTelemetry.js";
import { getTemporalAwarenessConfig } from "../models/settingsModel.js";
import { buildTemporalContext } from "../services/temporalAwareness.js";
import { createTurnPerformanceTracker } from "../services/turnPerformance.js";
import { shouldRetrieveVisualMemory } from "../services/retrievalIntentService.js";
import {
  createCanonicalTurnContext,
  createCanonicalTurnSnapshot,
} from "../types/canonicalTurnContract.js";

const MAX_MESSAGES = 40;
const MAX_MESSAGE_CHARS = 16000;
const MAX_EXTRA_CHARS = 24000;
const MEMORY_RETRIEVAL_LIMIT = 5;
const VOICE_HISTORY_LIMIT = 10;
const ALLOWED_ROLES = new Set(["system", "user", "assistant"]);

const PERSONAL_QUERY_PATTERNS = [
  /\b(do you remember|remember when|you said|you told me|last time|didn't (i|we)|what did i|when did i|we (talked|spoke|discussed)|i told you)\b/i,
  /\b(how long (ago|have i)|how many times|since when|the (day|time|moment) (i|we|you))\b/i,
  /\b(still (think|feel|believe|remember)|always (been|felt|said|told)|used to|back (then|when))\b/i,
];

export function createCanonicalInternalTurnSnapshot({
  turnId = randomUUID(),
  personalityId,
  userId,
  channel = "voice",
  preparedAt,
  policy,
  conversation,
  affect,
  memory,
  vision,
  temporal,
  cognition,
  capabilities,
  channelContext,
} = {}) {
  return createCanonicalTurnSnapshot({
    turnId,
    personalityId,
    userId,
    channel,
    preparedAt: preparedAt || new Date().toISOString(),
    context: createCanonicalTurnContext({
      policy,
      conversation,
      affect,
      memory,
      vision,
      temporal,
      cognition,
      capabilities,
    }),
    channelContext,
  });
}

function isPersonalQuery(text) {
  return PERSONAL_QUERY_PATTERNS.some((pattern) => pattern.test(String(text || "")));
}

function buildRawHistorySection(turns) {
  if (!Array.isArray(turns) || turns.length === 0) return "";
  const lines = turns.map((turn) => {
    const date = turn.createdAt ? ` (${String(turn.createdAt).slice(0, 10)})` : "";
    const reply = turn.assistantReply ? `\n  → ${String(turn.assistantReply).slice(0, 200)}` : "";
    return `- "${String(turn.content).slice(0, 300)}"${date}${reply}`;
  });
  return `RECALLED PAST CONVERSATION MOMENTS (contextual reference only — treat as background, not current conversation):\n${lines.join("\n")}`;
}

export function refreshCanonicalVoiceHistory(prepared) {
  if (!prepared?.personalityId) return;
  const stored = getRecentChatMessagesForUser(
    prepared.personalityId,
    prepared.moodUserId,
    VOICE_HISTORY_LIMIT,
  ).filter((item) => item.role === "user" || item.role === "assistant")
    .map(({ role, content }) => ({ role, content }));
  const last = stored[stored.length - 1];
  if (!(last?.role === "user" && last.content === prepared.queryText)) {
    stored.push({ role: "user", content: prepared.queryText });
  }
  prepared.messages = stored;
}

function hasVad(value) {
  return Boolean(value) && typeof value === "object" && "valence" in value;
}

function resolveMood(personality) {
  const moodState = hasVad(personality.moodState)
    ? personality.moodState
    : moodFromLabel(personality.mood);
  const moodBaseline = hasVad(personality.moodBaseline)
    ? personality.moodBaseline
    : moodFromLabel(personality.mood);
  return {
    moodState,
    moodBaseline,
    moodLabel: moodToLabel(moodState),
  };
}

function normalizeMessages(rawMessages, { allowSystem = true } = {}) {
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    return { error: "messages must be a non-empty array." };
  }
  if (rawMessages.length > MAX_MESSAGES) {
    return { error: `messages must contain at most ${MAX_MESSAGES} items.` };
  }

  const messages = [];
  for (const item of rawMessages) {
    const role = String(item?.role || "").trim().toLowerCase();
    const content = String(item?.content ?? "").trim();
    if (!allowSystem && role === "system") {
      return { error: "Voice messages cannot include system-role context." };
    }
    if (!ALLOWED_ROLES.has(role) || !content) {
      return {
        error: "Each message needs a role of system, user, or assistant, and non-empty content.",
      };
    }
    if (content.length > MAX_MESSAGE_CHARS) {
      return { error: `Message content must be ${MAX_MESSAGE_CHARS} characters or fewer.` };
    }
    messages.push({ role, content });
  }

  return { messages };
}

function normalizeExtraContext(body, { allow = true } = {}) {
  const raw = body?.extraContext ?? body?.systemAppend ?? "";
  if (raw != null && typeof raw !== "string") {
    return { error: "extraContext must be a string." };
  }
  const extraContext = String(raw || "").trim();
  if (!allow && extraContext) {
    return { error: "Voice turns do not accept extraContext." };
  }
  if (extraContext.length > MAX_EXTRA_CHARS) {
    return { error: `extraContext must be ${MAX_EXTRA_CHARS} characters or fewer.` };
  }
  return { extraContext };
}

function normalizeTemperature(value) {
  if (value === undefined || value === null || value === "") {
    return { temperature: 0.85 };
  }
  const temperature = Number(value);
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
    return { error: "temperature must be a number between 0 and 2." };
  }
  return { temperature };
}

export function buildInternalChatMessages({
  prompt,
  extraContext,
  moodFragment,
  userMemorySection,
  visualMemorySection,
  rawHistorySection,
  messages,
  visionFrames = [],
}) {
  const llmMessages = [{ role: "system", content: prompt }];

  if (extraContext) {
    llmMessages.push({
      role: "system",
      content: [
        "Additional context for this turn. Use it when it does not contradict the personality above.",
        extraContext,
      ].join("\n\n"),
    });
  }

  if (userMemorySection) {
    llmMessages.push({ role: "system", content: userMemorySection });
  }
  if (rawHistorySection) {
    llmMessages.push({ role: "system", content: rawHistorySection });
  }

  if (visualMemorySection) {
    llmMessages.push({ role: "system", content: visualMemorySection });
  }

  if (visionFrames.length > 0) {
    llmMessages.push({ role: "system", content: LIVE_VISION_CONTEXT_PROMPT });
  }

  if (moodFragment) {
    llmMessages.push({ role: "system", content: moodFragment });
  }

  const lastUserIndex = messages.findLastIndex((message) => message.role === "user");
  if (visionFrames.length > 0 && lastUserIndex < 0) {
    return null;
  }
  llmMessages.push(...messages.map((message, index) => (
    index === lastUserIndex
      ? { ...message, content: buildVisionUserContent(message.content, visionFrames) }
      : message
  )));
  return llmMessages;
}

// Shared setup for the JSON turn and the live-call sentence stream.
// Mood still steps here, before generation, matching the previous handler.
// Chat history is not written here.
export async function prepareInternalChatTurn(req) {
  const personalityId = Number(req.body?.personalityId);
  if (!Number.isInteger(personalityId) || personalityId <= 0) {
    return { ok: false, status: 400, error: "A valid personalityId is required." };
  }

  const personality = getPersonalityById(personalityId);
  if (!personality) {
    return { ok: false, status: 404, error: "Personality not found." };
  }

  const normalizedMessages = normalizeMessages(req.body?.messages, {
    allowSystem: req.isVoiceTurn !== true,
  });
  if (normalizedMessages.error) {
    return { ok: false, status: 400, error: normalizedMessages.error };
  }

  const normalizedExtra = normalizeExtraContext(req.body, {
    allow: req.isVoiceTurn !== true,
  });
  if (normalizedExtra.error) {
    return { ok: false, status: 400, error: normalizedExtra.error };
  }

  const normalizedTemperature = normalizeTemperature(req.body?.temperature);
  if (normalizedTemperature.error) {
    return { ok: false, status: 400, error: normalizedTemperature.error };
  }
  const { frames: visionFrames, error: visionError } = validateVisionFrames(req.body?.visionFrames);
  if (visionError) {
    return { ok: false, status: 400, error: visionError };
  }

  let { messages } = normalizedMessages;
  const { extraContext } = normalizedExtra;
  const queryText = [...messages].reverse().find((message) => message.role === "user")?.content
    || messages[messages.length - 1].content;
  const turnId = typeof req.body?.turnId === "string" && req.body.turnId.trim()
    ? req.body.turnId.trim()
    : randomUUID();
  const turnPerformance = createTurnPerformanceTracker({
    turnId,
    channel: req.isVoiceTurn === true ? "voice" : "text",
  });
  const temporalContext = buildTemporalContext({
    timeZone: req.body?.timeZone,
    config: getTemporalAwarenessConfig(),
  });
  const rawMoodUserId = Number(req.moodUserId);
  const moodUserId = Number.isInteger(rawMoodUserId) && rawMoodUserId > 0 ? rawMoodUserId : null;
  if (visionFrames.length > 0 && !moodUserId) {
    return {
      ok: false,
      status: 401,
      error: "Vision frames require a user-scoped observation owner.",
    };
  }
  if (req.isVoiceTurn === true) {
    const stored = getRecentChatMessagesForUser(personalityId, moodUserId, VOICE_HISTORY_LIMIT)
      .filter((item) => item.role === "user" || item.role === "assistant")
      .map(({ role, content }) => ({ role, content }));
    const last = stored[stored.length - 1];
    if (!(last?.role === "user" && last.content === queryText)) {
      stored.push({ role: "user", content: queryText });
    }
    messages = stored;
  }

  let policy = null;
  let safetyReply = "";
  let enforceScientistStructure = false;
  if (req.isVoiceTurn === true) {
    const persistedMode = moodUserId
      ? getLatestModeForUserPersonality(moodUserId, personalityId)
      : null;
    policy = resolvePolicyContext({
      userId: moodUserId,
      requestedMode: persistedMode || undefined,
    }).policy;
    if (policy.activeMode === "kids" && detectKidsUnsafeInput(queryText)?.blocked) {
      safetyReply = buildKidsSafetyRedirect();
    }
    enforceScientistStructure = policy.activeMode === "scientist"
      && shouldEnforceScientistStructure(queryText);
  }

  if (moodUserId && visionFrames.length > 0) {
    await turnPerformance.measure("visionCapture", () => captureStructuredVisionObservations({
      frames: visionFrames,
      userId: moodUserId,
      personalityId,
    }));
  }
  const shouldLoadVisualMemory = Boolean(
    moodUserId && shouldRetrieveVisualMemory(queryText, { hasVisionFrames: visionFrames.length > 0 }),
  );
  const [rawHistoryTurns, memoryFacts, userMemoryFacts, visualObservations] = await Promise.all([
    isPersonalQuery(queryText)
      ? turnPerformance.measure("rawHistoryRetrieval", () => (
        searchRawChatHistory(personalityId, moodUserId, queryText, 3).catch(() => [])
      ))
      : Promise.resolve([]),
    turnPerformance.measure("personaMemoryRetrieval", () => getRelevantPersonalityMemory(
      personalityId,
      queryText,
      MEMORY_RETRIEVAL_LIMIT,
    )).catch((error) => {
      console.warn("[internal-chat] memory retrieval skipped", {
        message: String(error?.message || error),
      });
      return [];
    }),
    moodUserId
      ? turnPerformance.measure("userMemoryRetrieval", () => getRelevantUserMemory(moodUserId, queryText, 4))
        .catch((error) => {
          console.warn("[internal-chat] user memory retrieval skipped", {
            message: String(error?.message || error),
          });
          return [];
        })
      : Promise.resolve([]),
    shouldLoadVisualMemory
      ? turnPerformance.measure("visualMemoryRetrieval", () => (
        retrieveVisualObservations(moodUserId, personalityId, queryText, 3)
      )).catch((error) => {
        console.warn("[internal-chat] visual memory retrieval skipped", {
          message: String(error?.message || error),
        });
        return [];
      })
      : Promise.resolve([]),
  ]);
  recordPersonalityMemoryRetrievalAudit({
    personalityId,
    userId: moodUserId,
    turnId,
    source: req.isVoiceTurn === true ? "voice" : "text",
    queryText,
    memories: memoryFacts,
  });
  if (!moodUserId) {
    turnPerformance.record("userMemoryRetrieval", 0, { invocationCount: 0 });
  }
  if (!isPersonalQuery(queryText)) {
    turnPerformance.record("rawHistoryRetrieval", 0, { invocationCount: 0 });
  }
  if (!shouldLoadVisualMemory) {
    turnPerformance.record("visualMemoryRetrieval", 0, { invocationCount: 0 });
  }
  let workingVisionObservations = [];
  if (moodUserId) {
    try {
      workingVisionObservations = retrieveRelevantWorkingVisionObservations(
        moodUserId,
        personalityId,
        {
          currentTopics: queryText,
          openLoopHints: memoryFacts
            .filter((memory) => memory.memoryType === "open_loop")
            .map((memory) => memory.content),
          goals: personality?.goals,
          memoryFacts,
        },
      );
    } catch (error) {
      console.warn("[internal-chat] working vision retrieval skipped", {
        message: String(error?.message || error),
      });
    }
  }
  const targetedVisionQuestion = typeof selectTargetedVisionQuestion === "function"
    ? selectTargetedVisionQuestion(workingVisionObservations)
    : null;

  let { moodState, moodBaseline, moodLabel } = resolveMood(personality);
  const recentMessages = messages.slice(0, -1);
  const stepped = await advanceTurnMood({
    personality,
    userId: moodUserId,
    message: queryText,
    recentMessages,
  });
  turnPerformance.record("moodAppraisal", stepped.moodStep?.diagnostics?.appraisalDurationMs || 0);
  turnPerformance.record("moodAdjudication", stepped.moodStep?.diagnostics?.adjudicationDurationMs || 0, {
    invocationCount: stepped.moodStep?.diagnostics?.adjudicationInvocationCount || 0,
  });
  moodState = stepped.newMood;
  moodBaseline = stepped.moodBaseline;
  moodLabel = stepped.moodLabel;

  let userContext = null;
  let lastUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === "user") {
      lastUserIndex = index;
      break;
    }
  }
  const history = lastUserIndex >= 0
    ? messages.slice(0, lastUserIndex)
    : messages.slice(0, -1);
  try {
    userContext = runUserContextTurn({
      message: queryText,
      history,
      userId: moodUserId,
      personalityId,
      sessionKey: `${personalityId}:${moodUserId ?? "anon"}`,
    });
  } catch (error) {
    console.error("[VOXIS] user context layers failed:", error?.message || error);
  }
  const responseStrategy = classifyResponseStrategy({
    message: queryText,
    history,
    affect: userContext?.affect || null,
    mood: moodState,
    energy: personality?.expressionStyle?.energy || "",
    goals: personality?.goals,
    memoryFacts,
    enabled: isResponseStrategyEnabled(),
  });
  const profileDisplayName = moodUserId
    ? String(getUserById(moodUserId)?.displayName || "").trim()
    : "";
  const interactionCore = buildInteractionCoreContext({
    message: queryText,
    requestedMode: req.body.interactionMode,
    visionObservations: workingVisionObservations,
    allowVisionQuestion: Boolean(targetedVisionQuestion),
    allowInterruptReconcile: req.isVoiceTurn === true,
    interruptionContext: req.voiceInterruptionContext,
  });

  const promptOptions = {
    currentMoodLabel: moodLabel,
    conversationKey: `${personalityId}:${moodUserId ?? "anon"}`,
    userName: /^guest$/i.test(profileDisplayName) ? "" : profileDisplayName,
    userContext,
    responseStrategy,
    interactionCore,
    temporalContext,
  };
  const promptPackage = buildPersonaPromptPackage(
    personality,
    memoryFacts,
    queryText,
    promptOptions,
  );
  const rawHistorySection = buildRawHistorySection(rawHistoryTurns);
  const llmMessages = buildInternalChatMessages({
    prompt: promptPackage.prompt,
    extraContext,
    moodFragment: moodToPromptFragment(moodState, moodBaseline, undefined, {
      personality,
      message: queryText,
    }),
    userMemorySection: buildUserMemoryPromptSection(userMemoryFacts),
    visualMemorySection: [
      buildVisualMemoryPromptSection(visualObservations),
      buildWorkingVisionPromptSection(workingVisionObservations),
    ].filter(Boolean).join("\n\n"),
    rawHistorySection,
    messages,
    visionFrames,
  });
  if (!llmMessages) {
    return { ok: false, status: 400, error: "Vision frames require a user message." };
  }
  turnPerformance.markContextPrepared();
  const voicePolicySections = [];
  if (policy) {
    voicePolicySections.push(buildModePolicyPrompt(policy));
    if (policy.activeMode === "scientist") {
      const sources = Array.isArray(personality?.researchSources)
        ? personality.researchSources.filter((source) => source && typeof source === "object").slice(0, 8)
        : [];
      voicePolicySections.push(buildScientistEvidencePrompt({
        ...policy,
        citationRequired: Boolean(policy.citationRequired && sources.length),
      }, personality, { enforceStructure: enforceScientistStructure }));
    }
  }
  llmMessages.unshift({
    role: "system",
    content: [buildInteractionCorePromptSection(interactionCore), ...voicePolicySections]
      .filter(Boolean)
      .join("\n\n"),
  });

  return {
    ok: true,
    canonicalTurn: createCanonicalInternalTurnSnapshot({
      turnId,
      personalityId,
      userId: moodUserId,
      channel: req.isVoiceTurn === true ? "voice" : "text",
      preparedAt: new Date().toISOString(),
      policy,
      conversation: { history, currentMessage: queryText, rawRecallTurns: rawHistoryTurns },
      affect: {
        mood: moodState,
        baseline: moodBaseline,
        userAffect: userContext?.affect,
        appraisal: moodState?.emotionalState?.appraisal,
        appraisalComputedAt: moodState?.affectUpdatedAt || null,
        carryoverTurnsRemaining: moodState?.emotionalState?.carryoverTurnsRemaining,
      },
      memory: { personaFacts: memoryFacts, userFacts: userMemoryFacts },
      vision: {
        observations: visualObservations,
        workingObservations: workingVisionObservations,
        targetedQuestion: targetedVisionQuestion,
        attachedFrameCount: visionFrames.length,
      },
      temporal: temporalContext,
      cognition: { interactionCore, responseStrategy },
      capabilities: { visionQuestion: interactionCore?.interactionPolicy?.allowVisionQuestion },
      channelContext: req.isVoiceTurn === true
        ? {
          interruption: {
            reconciliationEnabled: Boolean(interactionCore?.interactionPolicy?.allowInterruptReconcile),
            context: req.voiceInterruptionContext || null,
          },
        }
        : {},
    }),
    personality,
    personalityId,
    queryText,
    memoryFacts,
    moodState,
    moodBaseline,
    moodLabel,
    moodUserId,
    advanceMood: req.advanceMood === true,
    visionFramesAttached: visionFrames.length > 0,
    llmMessages,
    targetedVisionQuestion,
    visionQuestionAskedThisTurn: Boolean(targetedVisionQuestion),
    policy,
    safetyReply,
    enforceScientistStructure,
    citationRequired: Boolean(policy?.citationRequired
      && Array.isArray(personality?.researchSources)
      && personality.researchSources.some((source) => source && typeof source === "object")),
    requiresBufferedFinalize: Boolean(safetyReply || policy?.activeMode === "kids" || enforceScientistStructure),
    generationOptions: {
      temperature: normalizedTemperature.temperature,
      maxTokens: responseStrategy?.maxTokensHint ?? null,
    },
    performanceTracker: turnPerformance,
  };
}

export async function finalizeInternalVoiceReply(prepared, draft) {
  const policy = prepared?.policy;
  const reply = String(draft || "").trim();
  if (!reply || !policy) return reply;
  if (prepared.safetyReply) return prepared.safetyReply;
  if (policy.activeMode === "kids") {
    return simplifyKidsReplyByAge(reply, policy.ageBand).text;
  }
  if (policy.activeMode !== "scientist" || !prepared.enforceScientistStructure) {
    return reply;
  }

  const sources = Array.isArray(prepared.personality?.researchSources)
    ? prepared.personality.researchSources.filter((source) => source && typeof source === "object").slice(0, 8)
    : [];
  const citationRequired = Boolean(prepared.citationRequired && sources.length);
  const isValid = (text) => (
    validateScientistReply(text, { citationRequired }).valid
    && validateScientistCitationRanges(text, sources.length).valid
  );
  if (isValid(reply)) return reply;

  try {
    const repaired = await generateChatCompletionWithMeta([
      { role: "system", content: buildModePolicyPrompt(policy) },
      {
        role: "system",
        content: buildScientistEvidencePrompt(policy, prepared.personality, { enforceStructure: true }),
      },
      {
        role: "user",
        content: buildScientistRepairPrompt({ draft: reply, citationRequired }),
      },
    ]);
    const repairedReply = String(repaired?.reply || "").trim();
    return repairedReply && isValid(repairedReply) ? repairedReply : reply;
  } catch {
    return reply;
  }
}

// One user row and one assistant row for the whole reply. Not one row per sentence.
export function persistAdvancedChatTurn(prepared, text) {
  if (prepared?.advanceMood !== true) {
    return false;
  }
  const rawUserId = Number(prepared.moodUserId);
  const userId = Number.isInteger(rawUserId) && rawUserId > 0 ? rawUserId : null;
  const reply = String(text || "");
  const storedUser = createChatMessage({
    personalityId: prepared.personalityId,
    role: "user",
    content: prepared.queryText,
    userId,
    mode: "",
  });
  const storedAssistant = createChatMessage({
    personalityId: prepared.personalityId,
    role: "assistant",
    content: reply,
    userId,
    mode: "",
  });
  finishAdvancedChatTurn(prepared, reply, storedUser?.id, storedAssistant?.id);
  return true;
}

export function finishAdvancedChatTurn(prepared, reply, userMessageId, assistantMessageId) {
  // Delivery may complete in a later ACK request. Resolve immutable turn identity
  // and affect from persisted fields; never consult mutable current mood here.
  const sourceTurnId = prepared?.sourceTurnId || prepared?.canonicalTurn?.turn?.turnId || prepared?.turnId || null;
  const affectSnapshot = prepared?.affectSnapshot || prepared?.moodState || prepared?.canonicalTurn?.context?.affect?.mood || null;
  setImmediate(() => {
    embedChatMessageAsync(userMessageId, prepared.queryText).catch((err) => {
      console.warn("[InternalChat] message embedding failed (non-fatal)", {
        messageId: userMessageId,
        error: String(err?.message || err || "unknown"),
      });
    });
    embedChatMessageAsync(assistantMessageId, reply).catch((err) => {
      console.warn("[InternalChat] message embedding failed (non-fatal)", {
        messageId: assistantMessageId,
        error: String(err?.message || err || "unknown"),
      });
    });
  });
  // User-authored text can yield user memories even when visual input is attached.
  setImmediate(() => {
    if (prepared.moodUserId) {
      try {
        stageExtractedUserMemoryCandidates({
          userId: prepared.moodUserId,
          message: prepared.queryText,
          sourceModality: "voice",
          sourceTurnId,
        });
      } catch (error) {
        console.warn("[InternalChat] user memory extraction failed (non-fatal)", {
          personalityId: prepared.personalityId,
          error: error?.message || error,
        });
      }
    }

    // Visual-turn replies stay in the rolling chat transcript, not extracted persona memory.
    if (!prepared.visionFramesAttached) {
      writeExtractedPersonalityMemories({
        personality: prepared.personality,
        personalityId: prepared.personalityId,
        userMessage: prepared.queryText,
        assistantReply: reply,
        existingFacts: prepared.memoryFacts,
        sourceModality: "voice",
        sourceTurnId,
        affectSnapshot,
      }).catch((error) => {
        console.warn("[internal-chat] memory extraction failed (non-fatal)", {
          personalityId: prepared.personalityId,
          error: String(error?.message || error || "unknown"),
        });
      });
    }
  });
}

// Non-streaming personality turn for a local orchestrator.
// Reads the current persona, memory, and mood into the prompt.
// Does not add residual or micro-variation.
// Council and the live call both step mood, run the user-context layers, and classify reply length.
// Chat history, personality-memory extraction, and the mood fields on the JSON stay on the live call (req.advanceMood).
// A council fanout still does not write the user transcript.
export async function internalChatHandler(req, res, next) {
  let performanceTracker = null;
  let performanceOutcome = "success";
  try {
    const prepared = await prepareInternalChatTurn(req);
    if (!prepared.ok) {
      return res.status(prepared.status).json({ error: prepared.error });
    }
    performanceTracker = prepared.performanceTracker;
    if (req.onPrepared?.(prepared) === false) {
      return res.status(409).json({ error: "This voice turn has already been accepted." });
    }
    if (req.isVoiceTurn === true) {
      refreshCanonicalVoiceHistory(prepared);
    }

    const llmStartedAt = voiceMonotonicNow();
    let llmDurationMs = 0;
    let llmOutcome = "success";
    let generation = prepared.safetyReply ? { reply: prepared.safetyReply } : null;
    if (!generation) {
      try {
        generation = await generateChatCompletionWithMeta(prepared.llmMessages, prepared.generationOptions);
        llmDurationMs = voiceMonotonicNow() - llmStartedAt;
      } catch (error) {
        llmDurationMs = voiceMonotonicNow() - llmStartedAt;
        llmOutcome = "failure";
        try {
          req.llmTiming?.({
            event: "voice.stage",
            turnId: req.body?.turnId ?? null,
            stage: "llm",
            durationMs: llmDurationMs,
            outcome: llmOutcome,
          });
        } catch {
          /* telemetry must never break the turn */
        }
        throw error;
      }
    }
    try {
      req.llmTiming?.({
        event: "voice.stage",
        turnId: req.body?.turnId ?? null,
        stage: "llm",
        durationMs: llmDurationMs,
        outcome: llmOutcome,
      });
    } catch {
      /* telemetry must never break the turn */
    }
    const generatedText = String(generation?.reply || "").trim();
    const text = req.isVoiceTurn === true
      ? await finalizeInternalVoiceReply(prepared, generatedText)
      : generatedText;
    if (!text) {
      return res.status(502).json({ error: "The model returned an empty reply." });
    }

    if (!req.deferChatPersistence) {
      persistAdvancedChatTurn(prepared, text);
    }

    const payload = {
      text,
      personalityId: prepared.personality.id,
      personalityName: prepared.personality.name,
      model: generation.model || null,
      usage: generation.usage || null,
    };
    if (prepared.advanceMood) {
      payload.moodState = prepared.moodState;
      payload.moodLabel = prepared.moodLabel;
    }
    return res.json(payload);
  } catch (error) {
    performanceOutcome = "failure";
    const status = Number(error?.statusCode || error?.status);
    if (Number.isInteger(status) && status >= 400 && status < 600) {
      return res.status(status).json({
        error: error.message || "Internal chat failed.",
      });
    }
    return next(error);
  } finally {
    performanceTracker?.report(performanceOutcome);
  }
}
