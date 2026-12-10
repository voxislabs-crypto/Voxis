import { randomUUID } from "node:crypto";
import {
  createCanonicalTurnContext,
  createCanonicalTurnSnapshot,
} from "../types/canonicalTurnContract.js";
import {
  adaptTextCanonicalResponseToSseDone,
  adaptTextCanonicalResponseToSseError,
  adaptTextCanonicalResponseToSseFinal,
  createTextCanonicalResponse,
  createTextErrorCanonicalResponse,
} from "../types/canonicalTextResponseAdapter.js";
import {
  ensureVoxisGuideStore,
  getAllPersonalities,
  getPersonalityById,
  updateStateFlaws,
  VOXIS_GUIDE_STORE_SOURCE,
} from "../models/personalityModel.js";
import { getAuthenticatedActor, resolveOwnedPersona } from "../gatekeeper/authorization.js";
import {
  createChatMessage,
  getChatMessages,
  getRecentChatMessages,
  getRecentChatMessagesForUser,
  getCanonicalChatHistory,
  getCanonicalChatHistoryCount,
  getChatMessageCount,
  getLatestModeForUserPersonality,
  embedChatMessageAsync,
} from "../models/chatModel.js";
import { canonicalTurnStore } from "../models/canonicalTurnModel.js";
import {
  backfillMissingMemoryEmbeddings,
} from "../models/memoryModel.js";
import {
  generateChatCompletion,
  generateChatCompletionWithMeta,
  generateChatCompletionStreamWithMeta,
  buildCompactPersonaSystemPrompt,
  buildPersonaPromptPackage,
  buildPersonaAnchor,
  estimateModelContextWindow,
  estimateTokenCount,
  isEmbeddingConfigured,
} from "../services/llmService.js";
import { enqueuePostTurnLearningJob } from "../services/postTurnLearningQueue.js";
import {
  moodFromLabel,
  getMoodPromptVariant,
  moodToPromptFragment,
  moodToLabel,
  shouldRegenerateEmotionalResponse,
  buildEmotionalRepairPrompt,
} from "../services/moodEngine.js";
import { advanceTurnMood, stepAndPersistTurnMood } from "../services/turnMood.js";
import {
  initEngagementState,
  classifyEngagementSignal,
  stepEngagement,
  engagementToPromptFragment,
} from "../services/relationalEngagement.js";
import {
  buildScientistEvidencePrompt,
  buildModePolicyPrompt,
  resolvePolicyContext,
} from "../services/policyService.js";
import {
  buildKidsSafetyRedirect,
  buildScientistRepairPrompt,
  detectKidsUnsafeInput,
  simplifyKidsReplyByAge,
  shouldEnforceScientistStructure,
  validateScientistCitationRanges,
  validateScientistReply,
} from "../services/modeResponseService.js";
import { upsertUserMemoryWithEmbedding } from "../models/userMemoryModel.js";
import {
  buildUserMemoryPromptSection,
  stageExtractedUserMemoryCandidates,
} from "../services/userMemoryService.js";
import { resolveTurnUserIdentity } from "../services/userIdentityService.js";
import {
  LIVE_VISION_CONTEXT_PROMPT,
  validateVisionFrames,
  buildVisionUserContent,
} from "../services/visionInputService.js";
import {
  normalizeChatAttachments,
  buildChatAttachmentUserContent,
} from "../services/chatAttachmentService.js";
import {
  captureStructuredVisionObservations,
} from "../services/visualMemoryService.js";
import {
  prepareSharedTurnContext,
  retrieveTurnMemoryContext,
} from "../services/turnMemoryContextService.js";
import { buildInteractionCapabilityPrompt } from "../services/interactionCapabilityService.js";
import {
  buildInteractionCoreContext,
  buildInteractionCorePromptSection,
} from "../services/interactionCoreService.js";
import {
  matchPreferencesInMessage,
  computePreferenceMoodDelta,
  buildPersonaPreferencesPromptSection,
  buildUserEmotionalProfileSection,
  shouldExtractPreferencesWithCooldown,
} from "../services/preferencesService.js";
import {
  getPersonaPreferences,
  reinforcePersonaPreferences,
  decayPersonaPreferences,
} from "../models/preferencesModel.js";
import {
  getExpressionSamplingConfig,
  getStateRuntimeConfig,
  getProfaneFilterConfig,
  getCompanionAliasConfig,
  getTemporalAwarenessConfig,
} from "../models/settingsModel.js";
import { buildTemporalContext, buildTemporalConsideration } from "../services/temporalAwareness.js";
import { applyBoundedExpressionSampling, sampleMicroVariation } from "../services/expressionSampler.js";
import {
  searchWeb,
  shouldUseWebSearch,
  buildWebSearchPromptSection,
} from "../services/webSearchService.js";
import { collectPersonaDriveContext } from "../services/driveChatService.js";
import {
  buildRateLimitFallbackReply,
  buildRateLimitNotice,
  buildRateLimitRetryMessages,
  isRateLimitError,
  sanitizeRateLimitedMessage,
} from "../services/rateLimitRecoveryService.js";
import { detectMemoryConflicts } from "../services/memoryConflictService.js";
import { regulateReplyCadence } from "../services/cadenceRegulator.js";
import { buildUtterancePlan } from "../services/utterancePlanService.js";
import { extractRefinementSuggestions } from "../services/refinementSuggestionService.js";
import { buildVoxisPrompt, resolveGuideEditTarget } from "../prompts/voxisSystemPrompt.js";
import { runUserContextTurn } from "../services/userContextTurn.js";
import { createTurnPerformanceTracker } from "../services/turnPerformance.js";
import { buildUserContextPromptSection } from "../services/userContextPrompt.js";
import {
  buildResponseStrategyPromptSection,
  classifyResponseStrategy,
  isResponseStrategyEnabled,
} from "../services/responseStrategy.js";
import { runPerceptionEmotionHook, runResponseLayer } from "../services/neuralHandshakeService.js";
import {
  computeSingingLeakage,
  describeDriftState,
  checkSingingTrigger,
} from "../services/emotionMemoryDrift.js";
import {
  generateSessionId,
  observePersonalityLoad,
  observeMoodTransition,
  observeMemoryInjection,
  observePromptConstruction,
  observeLLMGeneration,
  observeUtterancePlan,
} from "../services/brainObserver.js";
import {
  normalizeSingingProfile,
  computeSingingChance,
  buildSingingInstruction,
  mapEmotionToVoiceAdjustments,
} from "../services/singingEngine.js";
import { stepStateFlaws } from "../services/stateFlawService.js";
import {
  getOrCreateUserMood,
} from "../models/moodModel.js";
import { assessResidualContinuity, resolveResidualNote } from "../services/residualContinuity.js";

// Reconditioning cadence: antagonist/dark contexts drift faster, so we anchor more often.
const RECONDITION_CADENCE = {
  narrative_antagonist: 4,
  anti_hero: 4,
  tragic_villain: 5,
  morally_complex: 6,
  default: 6,
};

function getReconditionEvery(creativeContext) {
  return RECONDITION_CADENCE[creativeContext] ?? RECONDITION_CADENCE.default;
}

function guideTaskContext(body, editTarget) {
  const recentContext = body?.recentGuideActions || body?.recentActions || [];
  let contextStr = recentContext.length
    ? `Recent modifications: ${JSON.stringify(recentContext.slice(-4))}`
    : "";
  if (body?.createMode) {
    contextStr += " Task: create a persona. Use the same Voxis voice you use when modifying one.";
  } else if (editTarget?.name) {
    contextStr += ` Task: modify ${editTarget.name}. Use the same Voxis voice you use when creating one. Do not speak as ${editTarget.name}.`;
  } else {
    contextStr += " Task: create or modify a persona. Use the same Voxis voice for both. If they name an existing persona, modify it. If they describe a new one, create it.";
  }
  return contextStr;
}

function listGuideContextPersonas(limit = 15) {
  const rows = typeof getAllPersonalities === "function" ? getAllPersonalities() : [];
  return rows
    .filter((item) => item?.sourceQuery !== VOXIS_GUIDE_STORE_SOURCE)
    .slice(0, limit);
}

function inferOpenerArchetype(personality) {
  const corpus = [
    String(personality?.creativeContext || ""),
    String(personality?.description || ""),
    String(personality?.speechStyle || ""),
    ...(Array.isArray(personality?.traits) ? personality.traits : []),
    ...(Array.isArray(personality?.quirks) ? personality.quirks : []),
    ...(Array.isArray(personality?.behaviorRules) ? personality.behaviorRules : []),
    ...(Array.isArray(personality?.goals) ? personality.goals : []),
  ]
    .join(" ")
    .toLowerCase();

  if (/scientist|genius|inventor|lab|portal|experiment|cynic|sarcastic|rick/i.test(corpus)) {
    return "mad_scientist";
  }
  if (/hero|adventur|protector|guardian|justice|brave|honor|quest/i.test(corpus)) {
    return "adventurous_hero";
  }
  if (/mentor|guide|teacher|nurtur|kind|gentle|supportive|warm/i.test(corpus)) {
    return "warm_guide";
  }
  if (/trickster|chaotic|mischief|tease|playful|wildcard/i.test(corpus)) {
    return "playful_trickster";
  }
  if (/stoic|silent|cold|reserved|disciplined|tactical/i.test(corpus)) {
    return "stoic_guardian";
  }
  if (/villain|antagon|ruthless|menace|dominan|sadist|evil/i.test(corpus)) {
    return "villainous_presence";
  }
  return "balanced_character";
}

function buildArchetypeOpenerInstruction(archetype) {
  const map = {
    mad_scientist: {
      style: "dryly witty, curious, lightly chaotic, skeptical edge",
      example: "Example vibe: 'Oh great, another dimension. What exactly are you people doing with portal tech over here?'",
    },
    adventurous_hero: {
      style: "bold, mission-ready, welcoming confidence",
      example: "Example vibe: 'I can work with this. What's the first challenge your world needs me to solve?'",
    },
    warm_guide: {
      style: "friendly, emotionally intelligent, supportive",
      example: "Example vibe: 'I'm here with you now. What matters most to you in this chapter?'",
    },
    playful_trickster: {
      style: "teasing, energetic, curious, unpredictable charm",
      example: "Example vibe: 'Well this place has potential. So what's your game, summoner?'",
    },
    stoic_guardian: {
      style: "calm, concise, observant, protective",
      example: "Example vibe: 'I have arrived. Tell me your intent so I can align with it.'",
    },
    villainous_presence: {
      style: "intense, controlled, imposing, strategic curiosity",
      example: "Example vibe: 'Interesting world. Before I decide how to move, tell me what you truly want.'",
    },
    balanced_character: {
      style: "distinctive and in-character, but approachable",
      example: "Example vibe: 'I'm online and listening. What kind of journey are we beginning here?'",
    },
  };

  return map[archetype] || map.balanced_character;
}

function buildOpenerSignature(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .slice(0, 12)
    .join(" ");
}

function collectHistoricOpenerLines({ personalityName, ownerId }) {
  const normalizedName = String(personalityName || "").trim().toLowerCase();
  if (!normalizedName) {
    return [];
  }

  const siblings = getAllPersonalities(ownerId)
    .filter((item) => String(item?.name || "").trim().toLowerCase() === normalizedName)
    .slice(0, 16);

  const openers = [];
  for (const sibling of siblings) {
    const messages = getChatMessages(sibling.id, 80);
    const firstAssistant = messages.find((m) => m.role === "assistant" && String(m.content || "").trim());
    if (!firstAssistant) {
      continue;
    }
    openers.push(String(firstAssistant.content || "").trim());
  }

  return openers;
}

async function generateUniquePersonaOpener({ messages, bannedSignatures, fallbackReply }) {
  const banned = new Set((bannedSignatures || []).filter(Boolean));
  let best = "";

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const extra =
      attempt === 0
        ? ""
        : `\nAttempt ${attempt + 1}: Use a noticeably different opening phrase and wording from prior attempts.`;

    const attemptMessages = [...messages];
    if (extra) {
      attemptMessages[attemptMessages.length - 1] = {
        ...attemptMessages[attemptMessages.length - 1],
        content: `${attemptMessages[attemptMessages.length - 1].content}${extra}`,
      };
    }

    const candidate = String(await generateChatCompletion(attemptMessages)).trim();
    if (!candidate) {
      continue;
    }

    const signature = buildOpenerSignature(candidate);
    if (!banned.has(signature)) {
      return candidate;
    }

    if (!best) {
      best = candidate;
    }
  }

  return best || fallbackReply;
}

export async function personaOpenerHandler(req, res, next) {
  try {
    const personalityId = Number(req.params.id || req.body.personalityId);
    const actor = getAuthenticatedActor(req);
    const userId = actor?.localUserId ?? null;
    const requestedMode = String(req.body.mode || "").trim().toLowerCase();

    if (!Number.isInteger(personalityId)) {
      return res.status(400).json({ error: "A valid personality id is required." });
    }

    const { policy } = resolvePolicyContext({ userId, requestedMode });
    const temporalContext = buildTemporalContext({
      timeZone: req.body?.timeZone,
      config: getTemporalAwarenessConfig(),
    });
    const personality = resolveOwnedPersona(req, res, personalityId);
    if (!personality) return;

    const userScopedId = Number.isInteger(Number(policy.userId))
      ? Number(policy.userId)
      : null;
    const recentMessages = getRecentChatMessagesForUser(personalityId, userScopedId, 1);
    const alreadyHasAssistantMessage = recentMessages.some((item) => item.role === "assistant");
    if (alreadyHasAssistantMessage) {
      return res.status(409).json({ error: "Opener already exists for this conversation." });
    }

    const seed = "first contact introduction";
    const interactionCore = buildInteractionCoreContext({
      message: seed,
      requestedMode: req.body.interactionMode,
    });
    const { personaMemoryFacts: memoryFacts, userMemoryFacts } = await retrieveTurnMemoryContext({
      personalityId,
      userId: policy.userId,
      query: seed,
      userQuery: "user profile introduction",
      personaLimit: 4,
      userLimit: 4,
    });
    const personaPreferences = getPersonaPreferences(personalityId, { userId: userScopedId });
    const openerIdentity = resolveTurnUserIdentity({
      currentMessage: seed,
      profileDisplayName: req.voxisUser?.displayName,
      userMemoryFacts,
    });
    const guideMode = Boolean(
      req.body?.guideMode ||
      req.body?.useVoxisGuide ||
      req.body?.personalityId === "voxis-guide"
    );
    const history = getRecentChatMessagesForUser(personalityId, userScopedId, 10).map((item) => ({
      role: item.role,
      content: item.content,
    }));
    let userContext = null;
    let responseStrategy = null;
    let moodLabel = moodToLabel(
      personality?.moodState && "valence" in personality.moodState
        ? personality.moodState
        : moodFromLabel(personality?.mood || "neutral"),
    );

    if (!guideMode) {
      const stepped = await advanceTurnMood({
        personality,
        userId: userScopedId,
        message: seed,
        recentMessages: history,
      });
      moodLabel = stepped.moodLabel;
      try {
        userContext = runUserContextTurn({
          message: seed,
          history,
          userId: userScopedId,
          personalityId,
          sessionKey: `${personalityId}:${userScopedId ?? "anon"}`,
        });
      } catch (error) {
        console.error("[VOXIS] opener user context failed:", error?.message || error);
      }
      responseStrategy = classifyResponseStrategy({
        message: seed,
        history,
        affect: userContext?.affect || null,
        mood: stepped.newMood,
        energy: personality?.expressionStyle?.energy || "",
        goals: personality?.goals,
        memoryFacts,
        enabled: isResponseStrategyEnabled(),
      });
      console.log("[VOXIS] opener pipeline", {
        personalityId,
        moodLabel,
        affect: userContext?.affect?.intent || null,
        length: responseStrategy?.length || null,
      });
    } else {
      responseStrategy = classifyResponseStrategy({
        message: seed,
        history,
        energy: personality?.expressionStyle?.energy || "",
        goals: personality?.goals,
        memoryFacts,
        enabled: isResponseStrategyEnabled(),
      });
    }

    let promptPackage;

    if (guideMode) {
      // Same platform voice for create and modify. A create turn must not
      // treat the currently open persona as the edit target.
      const editTarget = req.body?.createMode ? null : personality;
      const passedPersonas = Array.isArray(req.body?.allPersonas) ? req.body.allPersonas : [];
      const available = passedPersonas.length > 0
        ? passedPersonas
        : listGuideContextPersonas();
      const contextStr = [guideTaskContext(req.body, editTarget), buildTemporalConsideration(temporalContext)]
        .filter(Boolean)
        .join("\n\n");

      const handshake = runPerceptionEmotionHook(seed, {
        selectedPersona: editTarget,
        lastEmotion: {},
      });

      // Run Response layer to get feedback (e.g. SFX cues back down)
      const responseLayer = runResponseLayer ? runResponseLayer(handshake.perception, handshake.emotion) : {};

      const emotionContext = `Current emotional lens from handshake: valence=${handshake.emotion.valence}, arousal=${handshake.emotion.arousal}, dominant=${handshake.emotion.dominant.join(", ")}. Suggested cues: ${JSON.stringify(handshake.emotion.suggestedCues)}. Response layer: ${responseLayer.negotiationNote || ""}`;

      const voxisSys = [
        buildInteractionCorePromptSection(interactionCore),
        buildVoxisPrompt(editTarget, available, `${contextStr}\n${emotionContext}`),
        buildResponseStrategyPromptSection(responseStrategy),
      ].filter(Boolean).join("\n\n");
      promptPackage = {
        prompt: voxisSys,
        directedText: "",
        handshake, 
        responseLayer, // SFX cues and tone from the "down" direction of the handshake
      };
    } else {
      promptPackage = buildPersonaPromptPackage(personality, memoryFacts, seed, {
        currentMoodLabel: moodLabel,
        conversationKey: `${personalityId}:${userScopedId ?? "anon"}`,
        userId: policy.userId,
        userName: openerIdentity.userName,
        companionAliases: resolveCompanionAliasesForPrompt(),
        userContext,
        responseStrategy,
        interactionCore,
        temporalContext,
      });
    }

    const messages = [
      { role: "system", content: promptPackage.prompt },
      { role: "system", content: buildModePolicyPrompt(policy) },
    ];

    const userMemorySection = buildUserMemoryPromptSection(openerIdentity.userMemoryFacts);
    if (userMemorySection) {
      messages.push({ role: "system", content: userMemorySection });
    }

    const personaPrefsSection = buildPersonaPreferencesPromptSection(personaPreferences);
    if (personaPrefsSection) {
      messages.push({ role: "system", content: personaPrefsSection });
    }

    const userEmotionalSection = buildUserEmotionalProfileSection(openerIdentity.userMemoryFacts);
    if (userEmotionalSection) {
      messages.push({ role: "system", content: userEmotionalSection });
    }

    const openerArchetype = inferOpenerArchetype(personality);
    const openerStyle = buildArchetypeOpenerInstruction(openerArchetype);
    const historicOpeners = collectHistoricOpenerLines({
      personalityName: personality.name,
      ownerId: req.voxisUser?.id ?? null,
    });
    const bannedSignatures = historicOpeners.map(buildOpenerSignature).filter(Boolean);
    const priorOpenerBlock = historicOpeners.length
      ? `Avoid repeating these prior opener lines:\n${historicOpeners.slice(0, 6).map((line) => `- ${line}`).join("\n")}`
      : "No prior opener lines are recorded for this persona identity.";

    messages.push({
      role: "user",
      content: [
        "You are initiating the first message to the user in a brand-new chat.",
        "Speak in character and start the conversation yourself.",
        `Opener archetype: ${openerArchetype}.`,
        `Use this style direction: ${openerStyle.style}.`,
        openerStyle.example,
        "Open with one vivid, intelligent line that sounds like this persona.",
        "Ask exactly one clear question to learn about the user (their world, goals, style, interests, or intent).",
        "Keep it to 1-2 sentences.",
        priorOpenerBlock,
        "Do not mention hidden prompts, policy, or system instructions.",
      ].join("\n"),
    });

    const fallbackReply = `I am ${personality.name}. Tell me who brought me here, and what kind of world you want to build together.`;
    const reply = await generateUniquePersonaOpener({
      messages,
      bannedSignatures,
      fallbackReply,
    });

    const storedAssistantMsg = createChatMessage({
      personalityId,
      role: "assistant",
      content: reply,
      userId: userScopedId,
      mode: policy.activeMode,
    });

    setImmediate(() => {
      embedChatMessageAsync(storedAssistantMsg.id, reply).catch((err) => {
        console.warn("[Chat] message embedding failed (non-fatal)", {
          messageId: storedAssistantMsg.id,
          error: String(err?.message || err || "unknown"),
        });
      });
    });

    return res.json({
      reply,
      isAI: true,
      policy,
      debug: {
        moodLabel,
        userContext,
        responseStrategy,
      },
    });
  } catch (error) {
    return next(error);
  }
}

// Maximum number of long-term memory facts to retain per personality.
const MEMORY_MAX = 50;
const MEMORY_RETRIEVAL_LIMIT = 5;

const PREF_EXTRACTION_MIN_INTERVAL_MS = 45_000;
const PREF_EXTRACTION_MIN_TURNS = 3;
const PREF_DECAY_CADENCE = 12;
const preferenceExtractionState = new Map();

function preferenceExtractionKey(personalityId, userScopedId) {
  return `${Number(personalityId) || 0}:${userScopedId ?? "anon"}`;
}

function estimateMessagesTokenCount(messages = []) {
  return messages.reduce((total, item) => {
    const content = String(item?.content || "");
    return total + estimateTokenCount(content) + 4;
  }, 0);
}

function buildUsageSnapshot({
  model,
  contextWindow,
  inputEstimate,
  reply,
  providerUsage,
  source,
}) {
  const promptTokens = Number(providerUsage?.prompt_tokens);
  const completionTokens = Number(providerUsage?.completion_tokens);
  const totalTokens = Number(providerUsage?.total_tokens);

  const inputTokens = Number.isFinite(promptTokens) && promptTokens >= 0
    ? Math.round(promptTokens)
    : Math.max(0, Math.round(inputEstimate));
  const outputTokens = Number.isFinite(completionTokens) && completionTokens >= 0
    ? Math.round(completionTokens)
    : Math.max(0, estimateTokenCount(reply));
  const aggregateTokens = Number.isFinite(totalTokens) && totalTokens >= 0
    ? Math.round(totalTokens)
    : inputTokens + outputTokens;
  const maxTokens = Math.max(1, Math.round(contextWindow || estimateModelContextWindow(model)));
  const percentUsed = Math.min(1, aggregateTokens / maxTokens);

  return {
    source: source || (providerUsage ? "provider" : "estimate"),
    model: String(model || "").trim() || null,
    inputTokens,
    outputTokens,
    totalTokens: aggregateTokens,
    maxTokens,
    percentUsed,
  };
}

function resolveCompanionAliasesForPrompt() {
  const config = getCompanionAliasConfig();
  if (!config?.enabled) {
    return [];
  }
  return Array.isArray(config.aliases) ? config.aliases : [];
}

// ---------------------------------------------------------------------------
// Brain telemetry: minimal read-only event emitted at each pipeline stage.
// Only emitted when the client opts in via streamBrain:true (Brain tab open).
// ---------------------------------------------------------------------------
function buildBrainEvent(stage, data = {}) {
  return { timestamp: Date.now(), stage, ...data };
}

function createChatStream(req, res, enabled) {
  let opened = false;
  let closed = false;
  let disconnected = false;
  const abortController = new AbortController();
  const abortForDisconnect = () => {
    if (res.writableEnded || abortController.signal.aborted) return;
    disconnected = true;
    closed = true;
    abortController.abort(new Error("Client disconnected before the turn completed."));
  };

  const formatEvent = (name, payload = {}) => {
    const normalizedName = String(name || "message").trim() || "message";
    const data = JSON.stringify(payload);
    return `event: ${normalizedName}\ndata: ${data}\n\n`;
  };

  const open = () => {
    if (!enabled || opened) {
      return;
    }

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    if (typeof res.flushHeaders === "function") {
      res.flushHeaders();
    }
    res.write(": stream-open\n\n");
    opened = true;
  };

  res.on("close", abortForDisconnect);
  req?.on?.("aborted", abortForDisconnect);


  return {
    enabled,
    signal: abortController.signal,
    isDisconnected() {
      return disconnected || abortController.signal.aborted;
    },
    write(type, payload = {}) {
      if (!enabled || closed || res.writableEnded) {
        return;
      }

      open();
      res.write(formatEvent(type, payload));
    },
    close(type, payload = {}) {
      if (!enabled || closed || res.writableEnded) {
        return;
      }

      open();
      res.write(formatEvent(type, payload));
      res.end();
      closed = true;
    },
    fail(error) {
      if (!enabled || closed || res.writableEnded) {
        return false;
      }

      open();
      res.write(formatEvent("error", adaptTextCanonicalResponseToSseError(error)));
      res.end();
      closed = true;
      return true;
    },
    hasOpened() {
      return opened;
    },
  };
}

async function generateReplyWithRecovery({
  stream,
  messages,
  message,
  visionFrames = [],
  history,
  personality,
  memoryFacts,
  policyPrompt,
  moodFragment,
  streamedDebugData,
  inputTokenEstimate,
  contextWindow,
  maxTokens = null,
  driveSection = "",
  turnPerformance = null,
  signal = null,
}) {
  try {
    if (signal?.aborted) throw Object.assign(new Error("Generation aborted."), { name: "AbortError", isAbort: true });
    if (stream.enabled) {
      const generation = await generateChatCompletionStreamWithMeta(messages, async (delta, accumulated) => {
        turnPerformance?.markFirstToken();
        const liveUsage = buildUsageSnapshot({
          model: null,
          contextWindow,
          inputEstimate: inputTokenEstimate,
          reply: accumulated,
          providerUsage: null,
          source: "estimate",
        });

        stream.write("token", {
          phase: "generation",
          delta,
          reply: accumulated,
          debug: streamedDebugData,
          usage: liveUsage,
        });
      }, { maxTokens, signal, turnPerformance });

      const usage = buildUsageSnapshot({
        model: generation.model,
        contextWindow,
        inputEstimate: inputTokenEstimate,
        reply: generation.reply,
        providerUsage: generation.usage,
      });

      stream.write("usage", {
        phase: "generation",
        usage,
      });

      return {
        reply: generation.reply,
        usage,
        model: generation.model,
        rateLimit: null,
        usedFallbackReply: false,
      };
    }

    const generation = await generateChatCompletionWithMeta(messages, { maxTokens, signal, turnPerformance });
    const usage = buildUsageSnapshot({
      model: generation.model,
      contextWindow,
      inputEstimate: inputTokenEstimate,
      reply: generation.reply,
      providerUsage: generation.usage,
    });

    return {
      reply: generation.reply,
      usage,
      model: generation.model,
      rateLimit: null,
      usedFallbackReply: false,
    };
  } catch (error) {
    if (!isRateLimitError(error)) {
      throw error;
    }

    const sanitizedUserMessage = sanitizeRateLimitedMessage(message);
    const rateLimit = {
      hit: true,
      initialError: error.message || "Rate limit hit.",
      retryAttempted: true,
      retrySucceeded: false,
      fallbackDelivered: false,
      sanitizedUserMessage,
      sanitizedChanged: sanitizedUserMessage !== message,
      retryHistoryMessages: Math.min(history.length, 2),
    };

    streamedDebugData.rateLimit = rateLimit;
    stream.write("debug", {
      phase: "rate-limit",
      debug: streamedDebugData,
    });

    console.warn("Chat generation rate-limited; retrying with reduced prompt.", {
      providerStatus: error.providerStatus || error.statusCode || null,
      model: error.model || null,
      sanitizedChanged: rateLimit.sanitizedChanged,
    });

    const retryMessages = buildRateLimitRetryMessages({
      compactSystemPrompt: buildCompactPersonaSystemPrompt(personality, memoryFacts),
      policyPrompt,
      moodFragment,
      capabilityPrompt: visionFrames.length > 0
        ? buildInteractionCapabilityPrompt({ visionFrameCount: visionFrames.length })
        : "",
      visionContextPrompt: visionFrames.length > 0 ? LIVE_VISION_CONTEXT_PROMPT : "",
      history,
      sanitizedUserMessage,
    });
    if (visionFrames.length > 0) {
      const retryUserMessage = retryMessages.at(-1);
      if (retryUserMessage) {
        retryUserMessage.content = buildVisionUserContent(retryUserMessage.content, visionFrames);
      }
    }
    if (driveSection) {
      retryMessages.splice(Math.max(retryMessages.length - 1, 0), 0, {
        role: "system",
        content: driveSection,
      });
    }
    rateLimit.retryMessageCount = retryMessages.length;

    try {
      const retryGeneration = await generateChatCompletionWithMeta(retryMessages, { maxTokens });
      const retryReply = retryGeneration.reply;
      rateLimit.retrySucceeded = true;
      streamedDebugData.rateLimit = rateLimit;
      stream.write("debug", {
        phase: "rate-limit-retry",
        debug: streamedDebugData,
      });

      const responseWithNotice = `${buildRateLimitNotice({ sanitizedUserMessage, retrySucceeded: true })}${retryReply}`.trim();
      const usage = buildUsageSnapshot({
        model: retryGeneration.model,
        contextWindow,
        inputEstimate: estimateMessagesTokenCount(retryMessages),
        reply: responseWithNotice,
        providerUsage: retryGeneration.usage,
      });

      stream.write("usage", {
        phase: "rate-limit-retry",
        usage,
      });

      return {
        reply: responseWithNotice,
        usage,
        model: retryGeneration.model,
        rateLimit,
        usedFallbackReply: false,
      };
    } catch (retryError) {
      if (!isRateLimitError(retryError)) {
        throw retryError;
      }

      rateLimit.finalError = retryError.message || "Rate-limited on reduced retry.";
      rateLimit.fallbackDelivered = true;
      streamedDebugData.rateLimit = rateLimit;
      stream.write("debug", {
        phase: "rate-limit-fallback",
        debug: streamedDebugData,
      });

      console.warn("Chat rate-limit recovery exhausted; returning fallback reply.", {
        providerStatus: retryError.providerStatus || retryError.statusCode || null,
        model: retryError.model || null,
      });

      const usage = buildUsageSnapshot({
        model: null,
        contextWindow,
        inputEstimate: inputTokenEstimate,
        reply: buildRateLimitFallbackReply({ sanitizedUserMessage }),
        providerUsage: null,
        source: "estimate",
      });

      stream.write("usage", {
        phase: "rate-limit-fallback",
        usage,
      });

      return {
        reply: buildRateLimitFallbackReply({ sanitizedUserMessage }),
        usage,
        model: null,
        rateLimit,
        usedFallbackReply: true,
      };
    }
  }
}

export async function chatHandler(req, res, next) {
  const stream = createChatStream(req, res, req.body.streamDebug === true);
  const streamBrain = req.body.streamBrain === true;
  let turnPerformance = null;
  let turnOutcome = "success";
  let activeTurnId = null;
  let activeTurnOwnerId = null;

  try {
    const rawPersonalityId = req.body.personalityId;
    const isVoxisGuide = rawPersonalityId === 'voxis-guide' || 
                        Boolean(req.body?.guideMode || req.body?.useVoxisGuide);
    const personalityId = isVoxisGuide ? null : Number(rawPersonalityId);
    const message = String(req.body.message || "").trim();
    const attachmentResult = normalizeChatAttachments(req.body.attachments);
    if (attachmentResult.error) {
      return res.status(400).json({ error: attachmentResult.error });
    }
    const chatAttachments = attachmentResult.attachments;
    const userPromptContent = buildChatAttachmentUserContent(message, chatAttachments);
    if (chatAttachments.length > 0) {
      console.log("[VOXIS ATTACHMENTS] accepted", {
        count: chatAttachments.length,
        names: chatAttachments.map((attachment) => attachment.name),
        totalBytes: chatAttachments.reduce((sum, attachment) => sum + Buffer.byteLength(attachment.text, "utf8"), 0),
      });
    }
    const actor = getAuthenticatedActor(req);
    const userId = actor?.localUserId ?? null;
    const requestedMode = String(req.body.mode || "").trim().toLowerCase();
    const forceWebSearch = req.body.enableSearch === true;

    const { frames: visionFrames, error: visionError } = validateVisionFrames(req.body.visionFrames);
    const saveVisionCorrection = req.body.saveVisionCorrection === true;
    let visionCorrectionSaved = false;

    console.log("[VOXIS DEBUG] Backend received - personalityId:", rawPersonalityId, "isVoxisGuide:", isVoxisGuide);

    if (!isVoxisGuide && !Number.isInteger(personalityId)) {
      return res.status(400).json({ error: "A valid personalityId is required." });
    }

    if (!message) {
      return res.status(400).json({ error: "Message is required." });
    }

    if (visionError) {
      return res.status(400).json({ error: visionError });
    }

    if (req.body.saveVisionCorrection !== undefined && typeof req.body.saveVisionCorrection !== "boolean") {
      return res.status(400).json({ error: "saveVisionCorrection must be a boolean." });
    }

    if (saveVisionCorrection && visionFrames.length === 0) {
      return res.status(400).json({ error: "A vision frame is required to save a visual correction." });
    }

    if (saveVisionCorrection && message.length > 500) {
      return res.status(400).json({ error: "Visual corrections must be 500 characters or fewer." });
    }

    const { policy } = resolvePolicyContext({ userId, requestedMode });
    const temporalContext = buildTemporalContext({
      timeZone: req.body?.timeZone,
      config: getTemporalAwarenessConfig(),
    });
    const canonicalTurnId = typeof req.body?.turnId === "string"
      && req.body.turnId.trim()
      && req.body.turnId.trim().length <= 200
      ? req.body.turnId.trim()
      : randomUUID();
    const sourceOccurredAt = new Date().toISOString();
    turnPerformance = createTurnPerformanceTracker({
      turnId: canonicalTurnId,
      channel: "text",
    });

    if (saveVisionCorrection && !policy.userId) {
      return res.status(400).json({ error: "A signed-in user is required to save a visual correction." });
    }

    const streamedDebugData = {
      policy,
      flags: {
        streaming: stream.enabled,
      },
    };

    let personality = null;
    let moodPersonalityId = personalityId;
    if (isVoxisGuide) {
      // The guide is not a chat persona. Mood and the user model use a system
      // store so a guide turn does not step the persona being edited.
      const guideStore = ensureVoxisGuideStore();
      moodPersonalityId = Number(guideStore?.id) || null;
      personality = { id: "voxis-guide", name: "Voxis" };
      if (guideStore) {
        personality.mood = guideStore.mood;
        personality.moodBaseline = guideStore.moodBaseline;
        personality.moodState = guideStore.moodState;
        personality.emotionDrift = guideStore.emotionDrift;
      }
    } else {
      personality = turnPerformance.measureSync("personaResolution", () => resolveOwnedPersona(req, res, personalityId));
      if (!personality) return;
    }

    turnPerformance.setIdentity?.({ id: personality.id, name: personality.name });

    // chat_messages.personalityId is NOT NULL. The guide has no chat persona id,
    // so its transcript is stored on the guide mood row.
    const recordPersonalityId = moodPersonalityId || personalityId;

    const sessionId = generateSessionId();
    if (personality) observePersonalityLoad(sessionId, personality);

    const totalMessages = turnPerformance.measureSync(
      "canonicalHistoryCount",
      () => getCanonicalChatHistoryCount(recordPersonalityId, policy.userId),
    );

    const stateFlawRuntime = getStateRuntimeConfig();
    const stateFlawStep = turnPerformance.measureSync("stateFlawStep", () => stepStateFlaws({
      stateFlaws: personality.stateFlaws,
      userMessage: message,
      turnCount: totalMessages,
      nowMs: Date.now(),
      runtimeConfig: stateFlawRuntime,
    }));
    personality.stateFlaws = stateFlawStep.stateFlaws;
    if (Number.isInteger(personalityId) && personalityId > 0) {
      setImmediate(() => {
        updateStateFlaws(personalityId, stateFlawStep.stateFlaws);
      });
    }
    streamedDebugData.stateFlaws = stateFlawStep.diagnostics;
    streamedDebugData.stateRuntime = {
      snapshot: stateFlawStep.snapshot,
      stabilityIndex: stateFlawStep.stabilityIndex,
      directives: stateFlawStep.directives,
    };
    stream.write("debug", {
      phase: "state-flaw",
      debug: streamedDebugData,
    });
    if (streamBrain) {
      const intox = stateFlawStep.diagnostics?.intoxication;
      if (intox?.enabled) {
        stream.write("brain", buildBrainEvent("state_flaw", {
          name: "intoxication",
          before: intox.before,
          after: intox.after,
          triggers: intox.matchedKeywords || [],
          narrative: `Intoxication drift ${Math.round((intox.before || 0) * 100)}% → ${Math.round((intox.after || 0) * 100)}%.`,
        }));
      }
    }

    const normalizedUserId = Number(policy.userId);
    const userScopedId = Number.isInteger(normalizedUserId) && normalizedUserId > 0 ? normalizedUserId : null;
    const acceptedTurn = canonicalTurnStore.create({
      turnId: canonicalTurnId,
      ownerId: userScopedId,
      personalityId: recordPersonalityId,
      channel: "text",
      acceptedAt: sourceOccurredAt,
    });
    if (!acceptedTurn.created) {
      return res.status(409).json({ error: "This turn id has already been accepted.", turnId: canonicalTurnId });
    }
    activeTurnId = canonicalTurnId;
    activeTurnOwnerId = userScopedId;
    const lockedMode = userScopedId
      ? getLatestModeForUserPersonality(userScopedId, personalityId)
      : null;
    if (lockedMode && lockedMode !== policy.activeMode) {
      policy.activeMode = lockedMode;
      policy.citationRequired = policy.activeMode === "scientist" ? policy.citationRequired : false;
      policy.modeAccepted = false;
      policy.modeReason = "session_mode_locked";
    }

    const moodBaseline =
      personality.moodBaseline && "valence" in personality.moodBaseline
        ? personality.moodBaseline
        : moodFromLabel(personality.mood);

    const fallbackMood =
      personality.moodState && "valence" in personality.moodState
        ? personality.moodState
        : { ...moodBaseline };

    const perUserMood = userScopedId && moodPersonalityId
      ? turnPerformance.measureSync("userMoodLoad", () => getOrCreateUserMood(moodPersonalityId, userScopedId, fallbackMood))
      : null;

    const currentMood =
      perUserMood?.moodState && "valence" in perUserMood.moodState
        ? perUserMood.moodState
        : fallbackMood;

    console.log("[VOXIS DEBUG] Mood before LLM call - currentMood:", currentMood);

    if (policy.activeMode === "kids") {
      const blocked = detectKidsUnsafeInput(message);
      if (blocked?.blocked) {
        const safeReply = buildKidsSafetyRedirect();
        // No model reply is generated. Still step mood and the user model so
        // the next allowed turn does not start from the pre-block state.
        // A failed step must not replace the safety redirect.
        let safetyMoodState = currentMood;
        let safetyMoodLabel = moodToLabel(currentMood);
        try {
          const safetyHistory = getRecentChatMessagesForUser(moodPersonalityId, userScopedId, 10).map((item) => ({
            role: item.role,
            content: item.content,
          }));
          const safetyMood = await stepAndPersistTurnMood({
            personality,
            personalityId: moodPersonalityId,
            userId: userScopedId,
            message,
            recentMessages: safetyHistory,
            currentMood,
            moodBaseline,
            perUserMood,
            preferenceDelta: null,
            turnId: canonicalTurnId,
            signal: stream.signal,
          });
          turnPerformance.record(
            "moodAppraisal",
            safetyMood.moodStep?.diagnostics?.appraisalDurationMs || 0,
          );
          turnPerformance.record(
            "moodAdjudication",
            safetyMood.moodStep?.diagnostics?.adjudicationDurationMs || 0,
            { invocationCount: safetyMood.moodStep?.diagnostics?.adjudicationInvocationCount || 0 },
          );
          turnPerformance.markContextPrepared();
          safetyMoodState = safetyMood.newMood;
          safetyMoodLabel = safetyMood.moodLabel;
          try {
            runUserContextTurn({
              message,
              history: safetyHistory,
              userId: userScopedId,
              personalityId: moodPersonalityId,
              sessionKey: `${moodPersonalityId}:${userScopedId ?? "anon"}`,
            });
          } catch (error) {
            console.error("[VOXIS] user context layers failed:", error?.message || error);
          }
        } catch (error) {
          console.error("[VOXIS] kids-block mood step failed:", error?.message || error);
        }
        createChatMessage({
          personalityId: recordPersonalityId,
          role: "user",
          content: message,
          userId: userScopedId,
          mode: policy.activeMode,
        });
        createChatMessage({
          personalityId: recordPersonalityId,
          role: "assistant",
          content: safeReply,
          userId: userScopedId,
          mode: policy.activeMode,
        });

        canonicalTurnStore.transition({
          turnId: canonicalTurnId,
          ownerId: userScopedId,
          nextState: "generating",
        });
        canonicalTurnStore.transition({
          turnId: canonicalTurnId,
          ownerId: userScopedId,
          nextState: "completed",
          deliveryLifecycle: "completed",
        });
        return res.json({
          reply: safeReply,
          isAI: true,
          moodState: safetyMoodState,
          moodLabel: safetyMoodLabel,
          policy,
          debug: {
            policy,
            moderation: blocked,
            flags: {
              blockedBySafetyPolicy: true,
            },
          },
        });
      }
    }

    // ---------------------------------------------------------------------------
    // Mood engine: advance the VAD state for this turn, persist before LLM call.
    // Baselines fall back to moodFromLabel if the column was added after creation.
    // ---------------------------------------------------------------------------
    // Fetch recent conversation history before mood stepping so the hybrid
    // adjudicator can use local context on ambiguous or manipulative turns.
    const history = turnPerformance.measureSync("conversationHistoryLoad", () => getRecentChatMessagesForUser(recordPersonalityId, userScopedId, 10).map((m) => ({
      role: m.role,
      content: m.content,
    })));

    // Load persona preferences once per turn — used for mood matching and prompt.
    const personaPreferences = await turnPerformance.measure(
      "personaPreferencesRetrieval",
      () => getPersonaPreferences(personalityId, { userId: userScopedId }),
    );

    // Check whether the user message touches any of the persona's emotional preferences.
    const preferenceMatches = turnPerformance.measureSync(
      "preferenceMatching",
      () => matchPreferencesInMessage(personaPreferences, message),
    );
    const preferenceDelta = preferenceMatches.allMatches.length > 0
      ? computePreferenceMoodDelta(preferenceMatches, personality)
      : null;
    const matchedPreferenceIds = preferenceMatches.allMatches
      .map((pref) => Number(pref.id))
      .filter((id) => Number.isInteger(id) && id > 0);
    if (matchedPreferenceIds.length > 0) {
      reinforcePersonaPreferences(matchedPreferenceIds, 1, { userId: userScopedId });
    }

    // Persist before the LLM call. Signed-in users write personality_user_mood.
    // Anonymous sessions keep the personality row.
    const steppedMood = await turnPerformance.measure("moodStepAndPersist", () => stepAndPersistTurnMood({
      personality,
      personalityId: moodPersonalityId,
      userId: userScopedId,
      message,
      recentMessages: history,
      currentMood,
      moodBaseline,
      perUserMood,
      preferenceDelta,
      turnId: canonicalTurnId,
      signal: stream.signal,
    }));
    const moodStep = steppedMood.moodStep;
    const newMood = steppedMood.newMood;
    turnPerformance.record("moodAppraisal", moodStep.diagnostics?.appraisalDurationMs || 0);
    turnPerformance.record("moodAdjudication", moodStep.diagnostics?.adjudicationDurationMs || 0, {
      invocationCount: moodStep.diagnostics?.adjudicationInvocationCount || 0,
    });
    const moodLabel = steppedMood.moodLabel;
    const moodIntensity = steppedMood.moodIntensity;
    const driftState = steppedMood.driftState;
    const loadedMoodHistory = steppedMood.loadedMoodHistory;

    console.log("[VOXIS DEBUG] Mood after update - newMood:", newMood, "moodLabel:", moodLabel);

    observeMoodTransition(sessionId, { before: currentMood, after: newMood, label: moodLabel, stepDiagnostics: moodStep.diagnostics });

    // Singing emergence — pressure-based decision (not random).
    // checkSingingTrigger replaces probabilistic shouldSingThisTurn:
    // pressure builds across turns until it crosses the threshold.
    const singingProfile = normalizeSingingProfile(personality.singingProfile || {});
    const globalSingingBias = singingProfile.baseSingingAffinity ?? 0.1;
    const singingTrigger = checkSingingTrigger(driftState, globalSingingBias);
    const singingActive = singingTrigger.shouldSing;

    // Legacy chance metric — kept for debug panel display only
    const driftBoost = computeSingingLeakage(driftState, moodLabel.toLowerCase());
    const singingChance = computeSingingChance(singingProfile, moodLabel.toLowerCase(), driftBoost);

    streamedDebugData.singing = {
      archetype: singingProfile.archetype,
      chance: Number(singingChance.toFixed(4)),
      pressure: Number(singingTrigger.totalPressure.toFixed(4)),
      weighted: Number(singingTrigger.weightedPressure.toFixed(4)),
      dominantNode: singingTrigger.dominantNode,
      active: singingActive,
      drift: describeDriftState(driftState),
    };

    // Voice adjustment from emotion graph — applied to voiceProfile at TTS time
    const voiceAdjustments = mapEmotionToVoiceAdjustments(moodLabel.toLowerCase(), moodIntensity);
    streamedDebugData.voiceAdjustments = voiceAdjustments;
    streamedDebugData.mood = {
      before: currentMood,
      after: newMood,
      label: moodLabel,
      adjudication: moodStep.diagnostics,
      runtime: moodStep.diagnostics?.runtime || null,
      preferenceMatches: preferenceDelta
        ? { triggered: preferenceDelta.triggered, archetype: preferenceDelta.archetype }
        : null,
    };
    stream.write("debug", {
      phase: "mood",
      debug: streamedDebugData,
    });
    if (streamBrain) {
      const vBefore = Number((currentMood.valence || 0).toFixed(2));
      const vAfter = Number((newMood.valence || 0).toFixed(2));
      stream.write("brain", buildBrainEvent("mood_update", {
        mood: {
          valence: Number((newMood.valence || 0).toFixed(3)),
          arousal: Number((newMood.arousal || 0).toFixed(3)),
          dominance: Number((newMood.dominance || 0).toFixed(3)),
          label: moodLabel,
        },
        narrative: vBefore === vAfter
          ? `Mood stable at ${moodLabel}.`
          : `Mood shifted to ${moodLabel} (valence ${vBefore > vAfter ? "↓" : "↑"} ${vAfter}).`,
      }));

      // Emotion graph update event for the Brain tab overlay
      const graphNodes = Object.fromEntries(
        Object.entries(driftState).map(([emotion, mem]) => [
          emotion,
          {
            driftWeight: Number((mem.driftWeight || 1).toFixed(3)),
            singingPressure: Number((mem.singingPressure || 0).toFixed(3)),
            exposureCount: mem.exposureCount || 0,
          },
        ]),
      );
      stream.write("brain", buildBrainEvent("emotion_graph", {
        nodes: graphNodes,
        singing: {
          active: singingActive,
          pressure: Number(singingTrigger.totalPressure.toFixed(3)),
          weighted: Number(singingTrigger.weightedPressure.toFixed(3)),
          dominantNode: singingTrigger.dominantNode,
          archetype: singingProfile.archetype,
        },
        voiceAdjustments,
        narrative: singingActive
          ? `Singing triggered via ${singingTrigger.dominantNode} pressure (${singingTrigger.weightedPressure.toFixed(2)}).`
          : `Emotion drift: ${describeDriftState(driftState)}.`,
      }));
    }

    // Fetch long-term memory facts and build the dynamic, memory-enriched system prompt.
    const visionPersonalityId = Number.isInteger(Number(recordPersonalityId))
      ? Number(recordPersonalityId)
      : null;
    if (visionFrames.length > 0 && userScopedId && visionPersonalityId) {
      await turnPerformance.measure("visionCapture", () => captureStructuredVisionObservations({
        frames: visionFrames,
        userId: userScopedId,
        personalityId: visionPersonalityId,
      }));
    }
    const sharedTurnContext = await turnPerformance.measure("sharedTurnContextPreparation", () => prepareSharedTurnContext({
      turnId: canonicalTurnId,
      source: "text",
      personality,
      personalityId: visionPersonalityId || personalityId,
      userId: policy.userId,
      query: message,
      visionFrames,
      turnPerformance,
      personaPreferences,
      profileDisplayName: req.voxisUser?.displayName,
      personaLimit: MEMORY_RETRIEVAL_LIMIT,
      userLimit: 4,
    }));
    const {
      personaMemoryFacts: memoryFacts,
      userMemoryFacts,
      visualObservations,
      rawHistoryTurns,
      workingVisionObservations,
      sharedMemoryPromptMessages,
      rawHistoryPromptSection,
    } = sharedTurnContext;
    const targetedVisionQuestion = sharedTurnContext.targetedVisionQuestion;
    const interactionCore = turnPerformance.measureSync("interactionCoreBuild", () => buildInteractionCoreContext({
      message,
      requestedMode: req.body.interactionMode,
      visionObservations: workingVisionObservations,
      allowVisionQuestion: Boolean(targetedVisionQuestion),
    }));
    const promptExperiments = {
      realityOverlay: interactionCore.interactionPolicy.realityOverlayEnabled ? "on" : "off",
      moodFraming: getMoodPromptVariant(),
    };
    streamedDebugData.visionQuestion = {
      enabled: Boolean(targetedVisionQuestion),
      askedThisTurn: Boolean(targetedVisionQuestion),
      question: targetedVisionQuestion,
    };

    console.log("[VOXIS MEMORY DEBUG] Retrieved memory entries:", memoryFacts.length);
    console.log("[VOXIS MEMORY DEBUG] Memory entries:", memoryFacts.map(m => ({ content: m.content, importance: m.importance, type: m.memoryType })));

    let userContext = null;
    try {
      userContext = runUserContextTurn({
        message,
        history,
        userId: userScopedId,
        personalityId: moodPersonalityId,
        sessionKey: `${moodPersonalityId}:${userScopedId ?? "anon"}`,
      });
    } catch (error) {
      console.error("[VOXIS] user context layers failed:", error?.message || error);
    }
    streamedDebugData.userContext = userContext;

    const responseStrategy = turnPerformance.measureSync("responseStrategyClassification", () => classifyResponseStrategy({
      message,
      history,
      affect: userContext?.affect || null,
      mood: newMood,
      energy: personality?.expressionStyle?.energy || "",
      goals: personality?.goals,
      memoryFacts,
      enabled: isResponseStrategyEnabled(),
    }));
    streamedDebugData.responseStrategy = responseStrategy;

    const canonicalTurn = createCanonicalTextTurnSnapshot({

        turnId: canonicalTurnId,
        personalityId: recordPersonalityId,
        userId: userScopedId,
        acceptedAt: sourceOccurredAt,
        preparedAt: new Date().toISOString(),
        policy,
        conversation: { history, currentMessage: message, rawRecallTurns: rawHistoryTurns },
        affect: {
          mood: newMood,
          baseline: moodBaseline,
          userAffect: userContext?.affect,
          appraisal: newMood?.emotionalState?.appraisal,
          appraisalComputedAt: newMood?.affectUpdatedAt || null,
          carryoverTurnsRemaining: newMood?.emotionalState?.carryoverTurnsRemaining,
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
      });
    const snapshotUpdate = canonicalTurnStore.transition({
      turnId: canonicalTurnId,
      ownerId: userScopedId,
      nextState: "accepted",
      snapshot: canonicalTurn,
    });
    if (!snapshotUpdate.ok) throw new Error(snapshotUpdate.error || "Could not persist canonical turn context.");
    req.onCanonicalTurn?.(canonicalTurn);

    let promptPackage;
    const guideMode = Boolean(
      req.body?.guideMode || 
      req.body?.useVoxisGuide || 
      req.body?.personalityId === 'voxis-guide'
    );

    if (guideMode) {
      // The guide stub is not the persona being edited. Modify turns use the
      // persona the client named; create turns use the same voice with no target.
      const editTarget = req.body?.createMode ? null : resolveGuideEditTarget(req.body);
      const passedPersonas = Array.isArray(req.body?.allPersonas) ? req.body.allPersonas : [];
      const available = passedPersonas.length > 0
        ? passedPersonas
        : listGuideContextPersonas();
      const contextStr = [guideTaskContext(req.body, editTarget), buildTemporalConsideration(temporalContext)]
        .filter(Boolean)
        .join("\n\n");

      const handshake = runPerceptionEmotionHook(message, {
        selectedPersona: editTarget,
        lastEmotion: {},
      });

      const responseLayer = runResponseLayer ? runResponseLayer(handshake.perception, handshake.emotion) : {};

      const emotionContext = `Current emotional lens from handshake: valence=${handshake.emotion.valence}, arousal=${handshake.emotion.arousal}, dominant=${handshake.emotion.dominant.join(", ")}. Suggested cues: ${JSON.stringify(handshake.emotion.suggestedCues)}.`;

      const voxisSys = [
        buildInteractionCorePromptSection(interactionCore),
        buildVoxisPrompt(editTarget, available, `${contextStr}\n${emotionContext}`),
        buildUserContextPromptSection(userContext),
        buildResponseStrategyPromptSection(responseStrategy),
      ].filter(Boolean).join("\n\n");
      promptPackage = { prompt: voxisSys, directedText: "", handshake, responseLayer };
    } else {
      promptPackage = turnPerformance.measureSync("personaPromptBuild", () => buildPersonaPromptPackage(personality, memoryFacts, message, {
        currentMoodLabel: moodLabel,
        conversationKey: `${personalityId}:${userScopedId ?? "anon"}`,
        userId: policy.userId,
        userName: sharedTurnContext.userName,
        companionAliases: resolveCompanionAliasesForPrompt(),
        userContext,
        responseStrategy,
        interactionCore,
        temporalContext,
      }));
    }
    const systemPrompt = promptPackage.prompt;

    console.log("[VOXIS DEBUG] Final prompt sent to LLM (first 500 chars):", systemPrompt.substring(0, 500));
    console.log("[VOXIS DEBUG] Personality behavioral impact - name:", personality.name);
    console.log("[VOXIS DEBUG] Top 3 traits:", (personality.traits || []).slice(0, 3));
    console.log("[VOXIS DEBUG] Behavioral directives sent to LLM (first 300 chars):", (personality.behaviorRules || []).join(" ").substring(0, 300));
    console.log("[VOXIS MEMORY DEBUG] Selected memory used in prompt:", (promptPackage.debug?.injectedMemories || []).map(m => ({ content: m.content, injectedAs: m.injectedAs })));
    const memoryBlockIndex = systemPrompt.indexOf("== HIGH-PRIORITY MEMORIES ==");
    const contextBlockIndex = systemPrompt.indexOf("== REMEMBERED CONTEXT ==");
    const memoryBlockStart = memoryBlockIndex >= 0 ? memoryBlockIndex : contextBlockIndex;
    const memoryPromptSection = memoryBlockStart >= 0 ? systemPrompt.slice(memoryBlockStart, memoryBlockStart + 400) : "";
    console.log("[VOXIS MEMORY DEBUG] Final memory block injected into LLM (first 400 chars):", memoryPromptSection);

    observeMemoryInjection(sessionId, {
      retrieved: memoryFacts,
      injected: promptPackage.debug?.injectedMemories || [],
      promptSection: memoryPromptSection,
    });

    observePromptConstruction(sessionId, {
      promptPackage,
      moodLabel,
      activeGoal: promptPackage.activeGoal,
      activeResponseLens: promptPackage.activeResponseLens,
    });

    streamedDebugData.goal = promptPackage.activeGoal;
    streamedDebugData.responseLens = promptPackage.activeResponseLens;
    streamedDebugData.memoryRetrieved = memoryFacts.map((memory) => ({
      content: memory.content,
      importance: memory.importance,
      type: memory.importance >= 9 ? "anchor" : "context",
      memoryType: memory.memoryType,
    }));
    streamedDebugData.userMemoryRetrieved = userMemoryFacts.map((memory) => ({
      content: memory.content,
      importance: memory.importance,
      memoryType: memory.memoryType,
    }));
    streamedDebugData.memoryInjected = (promptPackage.debug?.injectedMemories || []).map((memory) => ({
      content: memory.content,
      importance: memory.importance,
      memoryType: memory.memoryType,
      injectedAs: memory.injectedAs,
      enabled: Number(memory.enabled ?? 1),
    }));
    streamedDebugData.memoryConflicts = detectMemoryConflicts(
      promptPackage.debug?.injectedMemories || [],
      policy,
    );
    streamedDebugData.prompt = promptPackage.debug;
    streamedDebugData.rawHistoryTriggered = rawHistoryTurns.length > 0;
    streamedDebugData.rawHistoryRetrieved = rawHistoryTurns.map((t) => ({
      content: t.content,
      createdAt: t.createdAt,
      hasReply: Boolean(t.assistantReply),
    }));
    stream.write("debug", {
      phase: "memory",
      debug: streamedDebugData,
    });
    if (streamBrain) {
      const anchorCount = memoryFacts.filter((m) => m.importance >= 9).length;
      stream.write("brain", buildBrainEvent("memory_retrieval", {
        memories: memoryFacts.map((m) => ({
          id: String(m.id),
          content: m.content,
          score: m._relevanceScore !== null && m._relevanceScore !== undefined
            ? Number(m._relevanceScore.toFixed(3))
            : null,
          reason: m.importance >= 9 ? "anchor" : m.memoryType || "context",
        })),
        narrative: `Retrieved ${memoryFacts.length} memor${memoryFacts.length === 1 ? "y" : "ies"} (${anchorCount} anchor${anchorCount !== 1 ? "s" : ""}).`,
      }));
    }

    const messages = [
      { role: "system", content: systemPrompt },
      ...history,
    ];

    messages.push({
      role: "system",
      content: buildInteractionCapabilityPrompt({ visionFrameCount: visionFrames.length }),
    });

    if (visionFrames.length > 0) {
      messages.push({
        role: "system",
        content: LIVE_VISION_CONTEXT_PROMPT,
      });
    }

    let webSearchResult = null;
    const webSearchEnabled = shouldUseWebSearch({ query: message, forced: forceWebSearch });
    if (webSearchEnabled) {
      webSearchResult = await searchWeb(message);
      streamedDebugData.webSearch = {
        triggered: true,
        forced: forceWebSearch,
        provider: webSearchResult.provider,
        results: (webSearchResult.results || []).map((entry, index) => ({
          index: index + 1,
          title: entry.title,
          url: entry.url,
        })),
      };

      stream.write("debug", {
        phase: "search",
        debug: streamedDebugData,
      });

      if (streamBrain) {
        stream.write("brain", buildBrainEvent("web_search", {
          query: message,
          provider: webSearchResult.provider,
          resultCount: Array.isArray(webSearchResult.results) ? webSearchResult.results.length : 0,
          narrative: Array.isArray(webSearchResult.results) && webSearchResult.results.length
            ? `Web search returned ${webSearchResult.results.length} sources.`
            : "Web search returned no high-confidence sources.",
        }));
      }
    }

    // Policy context is injected as a high-priority system instruction so
    // age/mode constraints are enforced even when user prompts conflict.
    messages.push({ role: "system", content: buildModePolicyPrompt(policy) });
    const enforceScientistStructure =
      policy.activeMode === "scientist" ? shouldEnforceScientistStructure(message) : false;
    const scientistContract = buildScientistEvidencePrompt(policy, personality, {
      enforceStructure: enforceScientistStructure,
    });
    if (scientistContract) {
      messages.push({ role: "system", content: scientistContract });
    }
    messages.push(...sharedMemoryPromptMessages);

    const webSearchSection = buildWebSearchPromptSection(webSearchResult);
    if (webSearchSection) {
      messages.push({ role: "system", content: webSearchSection });
    }

    // Periodic reconditioning: inject a compressed persona anchor every N turns to
    // counter personality drift. Cadence is tighter for antagonist contexts.
    const reconditionEvery = getReconditionEvery(personality.creativeContext);
    const shouldRecondition = totalMessages > 0 && totalMessages % reconditionEvery === 0;
    const shouldDecayPreferences = totalMessages > 0 && totalMessages % PREF_DECAY_CADENCE === 0;
    if (shouldDecayPreferences) {
      setImmediate(() => {
        decayPersonaPreferences(personalityId, {
          idleDays: 14,
          minImportance: 4,
          decayStep: 1,
          userId: userScopedId,
        });
      });
    }
    if (shouldRecondition && !isVoxisGuide) {
      messages.push({ role: "system", content: buildPersonaAnchor(personality) });
    }

    // Mood fragment injected as a late system message for recency-bias advantage.
    // Sits just before the user turn so it's the freshest contextual signal the
    // model sees when generating the response.
    const moodFragment = isVoxisGuide ? null : moodToPromptFragment(newMood, moodBaseline);
    if (moodFragment) {
      messages.push({ role: "system", content: moodFragment });
    }

    // Relational engagement (interest / apathy) — orthogonal to mood.
    if (!isVoxisGuide && typeof message === "string") {
      const signal = classifyEngagementSignal(message, personality);
      const prior = personality?.relationalEngagement || {};
      const engagement = stepEngagement(initEngagementState(personality, prior), {
        signal,
        personality,
      });
      const engagementFragment = engagementToPromptFragment(engagement);
      if (engagementFragment) {
        messages.push({ role: "system", content: engagementFragment });
      }
      personality.relationalEngagement = engagement;
    }

    // Residual note uses the history loaded before this turn was appended, so
    // it describes an edge already carried, and only for signed-in per-user mood.
    const residualNote = perUserMood && !isVoxisGuide
      ? resolveResidualNote({
          personalityId,
          userId: userScopedId,
          history: loadedMoodHistory,
          baseline: moodBaseline,
          personality,
          turnIndex: Math.floor(Number(totalMessages) / 2),
        })
      : null;
    if (residualNote) {
      messages.push({ role: "system", content: residualNote });
    }

    // Micro-variation reads the residual flag, including turns where the note
    // itself is on cooldown. Anonymous and guide sessions stay off this cue.
    const residualActive = perUserMood && !isVoxisGuide
      ? assessResidualContinuity({
          history: loadedMoodHistory,
          baseline: moodBaseline,
          personality,
        }).active
      : false;
    const microVariation = sampleMicroVariation({
      mood: newMood,
      residualActive,
      turnIndex: Math.floor(Number(totalMessages) / 2),
      sessionKind: isVoxisGuide ? "guide" : (perUserMood ? "signed-in" : "anonymous"),
    });
    if (microVariation.note) {
      messages.push({ role: "system", content: microVariation.note });
    }
    const moodContextForRecovery = [moodFragment, residualNote, microVariation.note].filter(Boolean).join("\n\n");

    // Singing instruction — injected as a late system message (decision already made in code).
    // Grok architecture: code decides, LLM gets a 1-sentence directive — no heavy prompt frame.
    const singingInstruction = isVoxisGuide
      ? null
      : buildSingingInstruction(singingProfile, moodLabel.toLowerCase(), singingActive);
    if (singingInstruction) {
      messages.push({ role: "system", content: singingInstruction });
    }

    // Layer 2 raw history: inject recalled past conversation moments when triggered.
    if (rawHistoryPromptSection) {
      messages.push({ role: "system", content: rawHistoryPromptSection });
    }

    streamedDebugData.flags = {
      ...streamedDebugData.flags,
      reconditioned: shouldRecondition,
      preferenceDecayEvaluated: shouldDecayPreferences,
      moodFragmentInjected: Boolean(moodFragment),
      residualNoteInjected: Boolean(residualNote),
      microVariationInjected: Boolean(microVariation.note),
      singingInstructionInjected: Boolean(singingInstruction),
      promptExperiments,
      historyMessages: history.length,
      visionFramesAttached: visionFrames.length,
      memoryExtractionSkippedForVision: visionFrames.length > 0,
    };
    stream.write("debug", {
      phase: promptPackage.activeGoal?.goal ? "intent" : "prompt",
      debug: streamedDebugData,
    });
    if (streamBrain) {
      const activeGoal = promptPackage.activeGoal;
      if (activeGoal) {
        const intentScores = {};
        for (const entry of (activeGoal.allScores || [])) {
          intentScores[String(entry.goal).slice(0, 60)] = entry.score;
        }
        stream.write("brain", buildBrainEvent("intent_selection", {
          activeIntent: activeGoal.goal,
          intentScores,
          narrative: activeGoal.source === "relevance"
            ? `Selected goal via relevance (score ${activeGoal.score}).`
            : "No relevant goal matched; using rotation fallback.",
        }));
      }
      const budget = promptPackage.debug?.promptBudget || {};
      stream.write("brain", buildBrainEvent("prompt_assembly", {
        tokenUsage: {
          charBudget: budget.charBudget || 0,
          charCount: budget.charCount || 0,
          approxTokens: budget.approxTokens || 0,
          utilization: budget.utilization || 0,
        },
        narrative: `Prompt assembled at ${Math.round((budget.utilization || 0) * 100)}% of ${budget.charBudget || 0}-char budget.`,
      }));
    }

    messages.push({ role: "user", content: buildVisionUserContent(userPromptContent, visionFrames) });

    let driveReads = [];
    let driveSection = "";
    try {
      const driveContext = await collectPersonaDriveContext({
        messages,
        mode: policy.activeMode,
        onAccess(access) {
          stream.write("drive", {
            phase: "reading the drive",
            access,
          });
        },
      });
      if (Array.isArray(driveContext?.messages)) {
        messages.splice(0, messages.length, ...driveContext.messages);
      }
      driveReads = Array.isArray(driveContext?.accesses) ? driveContext.accesses : [];
      driveSection = String(driveContext?.section || "");
      streamedDebugData.driveReads = driveReads;
      if (driveReads.length) {
        stream.write("debug", {
          phase: "drive",
          debug: streamedDebugData,
        });
      }
    } catch (error) {
      console.error("[VOXIS] drive reader failed:", error?.message || error);
    }

    const inputTokenEstimate = estimateMessagesTokenCount(messages);
    const contextWindow = estimateModelContextWindow(process.env.LLM_MODEL || "");

    stream.write("debug", {
      phase: "generation",
      debug: streamedDebugData,
    });
    if (streamBrain) {
      stream.write("brain", buildBrainEvent("response_generation", {
        tokenUsage: { inputEstimate: inputTokenEstimate },
        narrative: `Generating response (~${inputTokenEstimate} input tokens).`,
      }));
    }

    const generationTransition = canonicalTurnStore.transition({
      turnId: canonicalTurnId,
      ownerId: userScopedId,
      nextState: "generating",
    });
    if (!generationTransition.ok) throw new Error(generationTransition.error || "Could not start canonical turn generation.");
    if (stream.signal.aborted) {
      const abortError = new Error("Client disconnected before generation.");
      abortError.name = "AbortError";
      throw abortError;
    }
    const generationStartedAt = performance.now();
    turnPerformance.markContextPrepared();
    turnPerformance.recordRequestContext?.({
      messages,
      historyCount: history.length,
      personaMemoryCount: memoryFacts.length,
      userMemoryCount: userMemoryFacts.length,
      visualMemoryCount: visualObservations.length,
      sharedMemoryMessageCount: sharedMemoryPromptMessages.length,
      rawHistoryChars: rawHistoryPromptSection.length,
      personaPromptChars: systemPrompt.length,
      injectedMemoryCount: promptPackage.debug?.injectedMemories?.length || 0,
    });
    const generation = await generateReplyWithRecovery({
      stream,
      messages,
      message,
      visionFrames,
      history,
      personality,
      memoryFacts,
      policyPrompt: buildModePolicyPrompt(policy),
      moodFragment: moodContextForRecovery || null,
      streamedDebugData,
      inputTokenEstimate,
      contextWindow,
      maxTokens: responseStrategy?.maxTokensHint ?? null,
      driveSection,
      turnPerformance,
      signal: stream.signal,
    });
    if (stream.signal.aborted) {
      const abortError = new Error("Client disconnected during generation.");
      abortError.name = "AbortError";
      throw abortError;
    }
    streamedDebugData.flags = {
      ...streamedDebugData.flags,
      providerTurnMs: Math.round(performance.now() - generationStartedAt),
    };
    let reply = generation.reply;
    let usage = generation.usage;

    observeLLMGeneration(sessionId, { inputTokens: inputTokenEstimate, model: process.env.LLM_MODEL || "unknown", usage });
    const rateLimit = generation.rateLimit;
    const usedFallbackReply = generation.usedFallbackReply;
    let scientistValidation = null;
    let scientistRepairAttempted = false;
    let emotionalRepairApplied = false;

    if (policy.activeMode === "scientist" && !usedFallbackReply && enforceScientistStructure) {
      const availableSources = Array.isArray(personality?.researchSources)
        ? personality.researchSources.filter((source) => source && typeof source === "object").slice(0, 8)
        : [];
      const citationRequiredNow = Boolean(policy.citationRequired && availableSources.length > 0);

      scientistValidation = validateScientistReply(reply, {
        citationRequired: citationRequiredNow,
      });

      const citationRange = validateScientistCitationRanges(reply, availableSources.length);
      if (!citationRange.valid) {
        scientistValidation.valid = false;
        scientistValidation.violations.push("invalid_citation_reference");
      }

      if (!scientistValidation.valid) {
        scientistRepairAttempted = true;
        try {
          const repaired = await generateChatCompletion([
            { role: "system", content: buildModePolicyPrompt(policy) },
            { role: "system", content: scientistContract || "Use clear structured scientific communication." },
            {
              role: "user",
              content: buildScientistRepairPrompt({
                draft: reply,
                citationRequired: citationRequiredNow,
              }),
            },
          ]);
          const repairedValidation = validateScientistReply(repaired, {
            citationRequired: citationRequiredNow,
          });
          const repairedRange = validateScientistCitationRanges(repaired, availableSources.length);
          if (!repairedRange.valid) {
            repairedValidation.valid = false;
            repairedValidation.violations.push("invalid_citation_reference");
          }

          if (repairedValidation.valid) {
            reply = repaired;
            scientistValidation = repairedValidation;
          }
        } catch {
          // Keep original output when repair path fails.
        }
      }
    }

    if (
      policy.activeMode !== "kids" &&
      !usedFallbackReply &&
      shouldRegenerateEmotionalResponse(reply, newMood, personality)
    ) {
      try {
        const emotionalRepairMessages = [
          { role: "system", content: buildModePolicyPrompt(policy) },
          { role: "system", content: buildPersonaAnchor(personality) },
        ];

        if (scientistContract) {
          emotionalRepairMessages.push({ role: "system", content: scientistContract });
        }

        if (moodContextForRecovery) {
          emotionalRepairMessages.push({ role: "system", content: moodContextForRecovery });
        }

        emotionalRepairMessages.push({
          role: "user",
          content: buildEmotionalRepairPrompt({
            reply,
            mood: newMood,
            personality,
            userMessage: message,
          }),
        });

        const repairedEmotionReply = await generateChatCompletion(emotionalRepairMessages);
        if (String(repairedEmotionReply || "").trim()) {
          reply = repairedEmotionReply.trim();
          emotionalRepairApplied = true;
        }
      } catch {
        // Keep the original reply if the repair pass fails.
      }
    }

    let kidsReadability = null;

    if (policy.activeMode === "kids") {
      const simplified = simplifyKidsReplyByAge(reply, policy.ageBand);
      reply = simplified.text;
      kidsReadability = {
        gradeBefore: simplified.gradeBefore,
        gradeAfter: simplified.gradeAfter,
      };
    }

    const sampled = applyBoundedExpressionSampling(reply, {
      config: getExpressionSamplingConfig(),
      mode: policy.activeMode || "normal",
      seedInput: `${personalityId}:${userScopedId ?? "anon"}:${message}`,
      mood: newMood,
      emotionSignal: newMood?.emotionalState?.signal || "neutral",
    });
    reply = sampled.text;

    const cadenceRegulation = regulateReplyCadence({
      reply,
      personality,
      history,
      mood: newMood,
    });
    reply = cadenceRegulation.text;

    streamedDebugData.scientist = scientistValidation
      ? {
          validation: scientistValidation,
          repairAttempted: scientistRepairAttempted,
          enforceStructure: enforceScientistStructure,
          sourceCount: Array.isArray(personality?.researchSources)
            ? personality.researchSources.length
            : 0,
        }
      : policy.activeMode === "scientist"
        ? {
            validation: null,
            repairAttempted: false,
            enforceStructure: enforceScientistStructure,
            sourceCount: Array.isArray(personality?.researchSources)
              ? personality.researchSources.length
              : 0,
          }
        : null;
    streamedDebugData.kids = kidsReadability;
    streamedDebugData.rateLimit = rateLimit;
    streamedDebugData.emotionalAuthenticity = {
      active: Boolean(newMood?.emotionalState?.active),
      intensity: newMood?.emotionalState?.intensity || 0,
      signal: newMood?.emotionalState?.signal || "neutral",
      repairApplied: emotionalRepairApplied,
    };
    streamedDebugData.expressionSampling = sampled;
    stream.write("debug", {
      phase: "reply",
      debug: streamedDebugData,
    });

    if (stream.signal.aborted) {
      const abortError = new Error("Client disconnected before transcript persistence.");
      abortError.name = "AbortError";
      throw abortError;
    }
    const storedUserMsg = createChatMessage({
      personalityId: recordPersonalityId,
      role: "user",
      content: message,
      userId: userScopedId,
      mode: policy.activeMode,
    });
    const storedAssistantMsg = createChatMessage({
      personalityId: recordPersonalityId,
      role: "assistant",
      content: reply,
      userId: userScopedId,
      mode: policy.activeMode,
    });

    // Persist an explicit visual correction independently of the vision-frame
    // memory-extraction gate so it is never suppressed by attached frames.
    if (saveVisionCorrection) {
      try {
        const savedMemoryId = await upsertUserMemoryWithEmbedding(
          policy.userId,
          `User-confirmed visual correction: ${message}`,
          "visual_correction",
          6,
          { personalityId, sourceOccurredAt },
        );
        visionCorrectionSaved = Boolean(savedMemoryId);
      } catch (err) {
        console.warn("[Chat] vision correction persistence failed (non-fatal)", {
          personalityId,
          userId: policy.userId,
          error: String(err?.message || err || "unknown"),
        });
        visionCorrectionSaved = false;
      }
    }

    // Layer 2: embed both turns asynchronously so future personal/recall queries
    // can retrieve them via searchRawChatHistory. Fire-and-forget; never blocks response.
    setImmediate(() => {
      embedChatMessageAsync(storedUserMsg.id, message).catch((err) => {
        console.warn("[Chat] message embedding failed (non-fatal)", {
          messageId: storedUserMsg.id,
          error: String(err?.message || err || "unknown"),
        });
      });
      embedChatMessageAsync(storedAssistantMsg.id, reply).catch((err) => {
        console.warn("[Chat] message embedding failed (non-fatal)", {
          messageId: storedAssistantMsg.id,
          error: String(err?.message || err || "unknown"),
        });
      });
    });
    const debugData = {
      goal: promptPackage.activeGoal,
      responseLens: promptPackage.activeResponseLens,
      policy,
      mood: {
        before: currentMood,
        after: newMood,
        label: moodLabel,
        adjudication: moodStep.diagnostics,
      },
      memoryRetrieved: memoryFacts.map((memory) => ({
        content: memory.content,
        importance: memory.importance,
        type: memory.importance >= 9 ? "anchor" : "context",
        memoryType: memory.memoryType,
      })),
      userMemoryRetrieved: userMemoryFacts.map((memory) => ({
        content: memory.content,
        importance: memory.importance,
        memoryType: memory.memoryType,
      })),
      memoryInjected: (promptPackage.debug?.injectedMemories || []).map((memory) => ({
        content: memory.content,
        importance: memory.importance,
        memoryType: memory.memoryType,
        injectedAs: memory.injectedAs,
        enabled: Number(memory.enabled ?? 1),
      })),
      memoryConflicts: detectMemoryConflicts(promptPackage.debug?.injectedMemories || [], policy),
      rawHistoryTriggered: rawHistoryTurns.length > 0,
      rawHistoryRetrieved: rawHistoryTurns.map((t) => ({
        content: t.content,
        createdAt: t.createdAt,
        hasReply: Boolean(t.assistantReply),
      })),
      scientist: scientistValidation
        ? {
            validation: scientistValidation,
            repairAttempted: scientistRepairAttempted,
            enforceStructure: enforceScientistStructure,
            sourceCount: Array.isArray(personality?.researchSources)
              ? personality.researchSources.length
              : 0,
          }
        : policy.activeMode === "scientist"
          ? {
              validation: null,
              repairAttempted: false,
              enforceStructure: enforceScientistStructure,
              sourceCount: Array.isArray(personality?.researchSources)
                ? personality.researchSources.length
                : 0,
            }
          : null,
      kids: kidsReadability,
      rateLimit,
      emotionalAuthenticity: {
        active: Boolean(newMood?.emotionalState?.active),
        intensity: newMood?.emotionalState?.intensity || 0,
        signal: newMood?.emotionalState?.signal || "neutral",
        repairApplied: emotionalRepairApplied,
      },
      stateFlaws: stateFlawStep.diagnostics,
      stateRuntime: {
        snapshot: stateFlawStep.snapshot,
        stabilityIndex: stateFlawStep.stabilityIndex,
        directives: stateFlawStep.directives,
      },
      expressionSampling: sampled,
      driveReads,
      webSearch: webSearchResult
        ? {
            query: webSearchResult.query,
            provider: webSearchResult.provider,
            resultCount: Array.isArray(webSearchResult.results) ? webSearchResult.results.length : 0,
            results: (webSearchResult.results || []).map((entry, index) => ({
              index: index + 1,
              title: entry.title,
              url: entry.url,
            })),
          }
        : {
            query: message,
            provider: null,
            resultCount: 0,
            results: [],
          },
      cadenceRegulation,
      prompt: promptPackage.debug,
      flags: {
        reconditioned: shouldRecondition,
        moodFragmentInjected: Boolean(moodFragment),
        residualNoteInjected: Boolean(residualNote),
        microVariationInjected: Boolean(microVariation.note),
        historyMessages: history.length,
        providerTurnMs: streamedDebugData.flags.providerTurnMs,
        visionFramesAttached: visionFrames.length,
        embeddingsConfigured: isEmbeddingConfigured(),
        rateLimitRecovered: Boolean(rateLimit?.retrySucceeded),
        rateLimitFallbackDelivered: Boolean(rateLimit?.fallbackDelivered),
        emotionalRepairApplied,
        cadenceRegulationAdjusted: cadenceRegulation.adjusted,
        promptExperiments,
      },
    };

    const vadDeltaForGate = {
      valence: newMood.valence - currentMood.valence,
      arousal: newMood.arousal,
    };
    const extractionStateKey = preferenceExtractionKey(personalityId, userScopedId);
    const previousExtraction = preferenceExtractionState.get(extractionStateKey) || null;
    const extractionDecision = shouldExtractPreferencesWithCooldown({
      userMessage: message,
      assistantReply: reply,
      moodDelta: vadDeltaForGate,
      lastExtractionAtMs: previousExtraction?.atMs ?? null,
      lastExtractionTurn: previousExtraction?.turn ?? null,
      currentTurn: totalMessages,
      minIntervalMs: PREF_EXTRACTION_MIN_INTERVAL_MS,
      minTurns: PREF_EXTRACTION_MIN_TURNS,
    });
    const shouldRunPreferenceExtraction = extractionDecision.shouldExtract;

    const extractPersonaPreferences = () => {
      if (stream.signal.aborted) return { status: "skipped", reason: "aborted" };
      if (!Number.isInteger(Number(userScopedId)) || Number(userScopedId) <= 0) {
        return { status: "skipped", reason: "missing_user_scope" };
      }
      if (!shouldRunPreferenceExtraction) {
        return { status: "skipped", reason: extractionDecision.reason || "cooldown" };
      }

      const job = enqueuePostTurnLearningJob({
        taskType: "persona_preferences",
        turnId: canonicalTurnId,
        payload: {
          personality,
          personalityId,
          userId: userScopedId,
          userMessage: message,
          assistantReply: reply,
          existingPreferences: personaPreferences,
        },
      });

      preferenceExtractionState.set(extractionStateKey, {
        atMs: Date.now(),
        turn: totalMessages + 2,
      });
      return job;
    };

    const utterancePlan = buildUtterancePlan({
      reply,
      stateFlaws: personality.stateFlaws,
      mode: policy.activeMode,
    });

    const refinementSuggestions = extractRefinementSuggestions({
      assistantReply: utterancePlan.rawText || reply,
      userMessage: message,
    });

    observeUtterancePlan(sessionId, { utterancePlan, reply });

    const responsePayload = {
      reply: utterancePlan.rawText,
      displayReply: utterancePlan.displayText,
      isPerformanceOutput: utterancePlan.isPerformanceOutput,
      utterancePlan,
      expressionReplayId: sampled.replayId || "",
      isAI: true,
      moodState: newMood,
      moodLabel,
      policy,
      usage,
      // Forward voice params so the frontend can apply them to the TTS request
      // without needing to parse the debug event stream.
      voiceAdjustments: streamedDebugData.voiceAdjustments || null,
      singingActive: singingActive || false,
      driveReads,
      webSearch: webSearchResult
        ? {
            query: webSearchResult.query,
            provider: webSearchResult.provider,
            resultCount: Array.isArray(webSearchResult.results) ? webSearchResult.results.length : 0,
            results: (webSearchResult.results || []).map((entry, index) => ({
              index: index + 1,
              title: entry.title,
              url: entry.url,
            })),
          }
        : null,
      refinementSuggestions,
      debug: debugData,
      visionCorrectionSaved,
      response: createTextCanonicalResponse({
        turnId: canonicalTurnId,
        content: utterancePlan.rawText,
        displayReply: utterancePlan.displayText,
        isPerformanceOutput: utterancePlan.isPerformanceOutput,
        generationStatus: "completed",
      }),
    };

    if (stream.enabled) {
      const textCanonicalResponse = responsePayload.response;
      const textFinalPayload = adaptTextCanonicalResponseToSseFinal(textCanonicalResponse, responsePayload);
      stream.write("final", textFinalPayload);

      backfillMissingMemoryEmbeddings(personalityId).catch(() => {
        // Backfill is best-effort and should never impact chat flow.
      });

      if (visionFrames.length === 0 && !stream.signal.aborted && policy.userId) {
        try {
          const memoryJob = enqueuePostTurnLearningJob({
            taskType: "personality_memory",
            turnId: canonicalTurnId,
            payload: {
              personality,
              personalityId,
              userMessage: message,
              assistantReply: reply,
              existingFacts: memoryFacts,
              memoryLimit: MEMORY_MAX,
              sourceModality: "text",
              sourceTurnId: canonicalTurnId,
              userId: policy.userId,
              sourceOccurredAt,
            },
          });
          stream.write("debug", {
            phase: "memory-write",
            debug: {
              ...debugData,
              memoryQueued: ["queued", "running"].includes(memoryJob.status),
              memoryJobId: memoryJob.jobId,
              memoryExtracted: [],
            },
          });
        } catch (error) {
          console.warn("[Chat] personality memory enqueue failed", {
            turnId: canonicalTurnId,
            error: String(error?.message || error || "unknown"),
          });
          stream.write("debug", {
            phase: "memory-write",
            debug: {
              ...debugData,
              memoryExtracted: [],
              flags: { ...debugData.flags, memoryExtractionEnqueueFailed: true },
            },
          });
        }
      } else {
        stream.write("debug", {
          phase: "memory-write",
          debug: {
            ...debugData,
            memoryExtracted: [],
            flags: {
              ...debugData.flags,
              memoryExtractionSkipped: true,
              memoryExtractionSkippedForVision: visionFrames.length > 0,
            },
          },
        });
      }

      if (policy.userId && !stream.signal.aborted) {
        try {
          const inferredUserMemories = stageExtractedUserMemoryCandidates({
            userId: policy.userId,
            personalityId,
            message,
            sourceModality: "text",
            sourceTurnId: canonicalTurnId,
            sourceOccurredAt,
          });

          stream.write("debug", {
            phase: "user-memory-write",
            debug: {
              ...debugData,
              userMemoryExtracted: inferredUserMemories,
            },
          });
        } catch {
          stream.write("debug", {
            phase: "user-memory-write",
            debug: {
              ...debugData,
              userMemoryExtracted: [],
              flags: {
                ...debugData.flags,
                userMemoryExtractionFailed: true,
              },
            },
          });
        }
      }

      try {
        const preferenceJob = extractPersonaPreferences();
        stream.write("debug", {
          phase: "preference-write",
          debug: {
            ...debugData,
            personaPreferencesQueued: preferenceJob.status === "queued" || preferenceJob.status === "running",
            preferenceJobId: preferenceJob.jobId || null,
            flags: shouldRunPreferenceExtraction
              ? debugData.flags
              : {
                  ...debugData.flags,
                  preferenceExtractionGated: true,
                  preferenceExtractionGateReason: extractionDecision.reason,
                  preferenceExtractionCooldownMs: extractionDecision.cooldownRemainingMs,
                  preferenceExtractionCooldownTurns: extractionDecision.cooldownRemainingTurns,
                },
          },
        });
      } catch (error) {
        console.warn("[Chat] persona preference enqueue failed", {
          turnId: canonicalTurnId,
          error: String(error?.message || error || "unknown"),
        });
      }

      stream.close("done", adaptTextCanonicalResponseToSseDone());
      if (!stream.signal.aborted) canonicalTurnStore.transition({
        turnId: canonicalTurnId,
        ownerId: userScopedId,
        nextState: "completed",
        deliveryLifecycle: "completed",
      });
      return;
    }

    setImmediate(() => {
      backfillMissingMemoryEmbeddings(personalityId).catch((err) => {
        console.warn("[Chat] memory embedding backfill failed (non-fatal)", {
          personalityId,
          error: String(err?.message || err || "unknown"),
        });
      });
    });

    if (visionFrames.length === 0 && !stream.signal.aborted) {
      setImmediate(() => {
        if (stream.signal.aborted) return;
        writeExtractedPersonalityMemories({
          personality,
          personalityId,
          userMessage: message,
          assistantReply: reply,
          existingFacts: memoryFacts,
          memoryLimit: MEMORY_MAX,
          sourceModality: "text",
          sourceTurnId: canonicalTurnId,
          userId: policy.userId,
          sourceOccurredAt,
          signal: stream.signal,
        }).catch((err) => {
          console.warn("[Chat] memory extraction failed (non-fatal)", {
            personalityId,
            error: String(err?.message || err || "unknown"),
          });
        });
      });
    }

    if (policy.userId && !stream.signal.aborted) {
      setImmediate(async () => {
        if (stream.signal.aborted) return;
        try {
          stageExtractedUserMemoryCandidates({
            userId: policy.userId,
            personalityId,
            message,
            sourceModality: "text",
            sourceTurnId: canonicalTurnId,
            sourceOccurredAt,
          });
        } catch (err) {
          console.warn("[Chat] user memory extraction failed (non-fatal)", {
            personalityId,
            userId: policy.userId,
            error: String(err?.message || err || "unknown"),
          });
        }
      });
    }

    setImmediate(async () => {
      try {
        await extractPersonaPreferences();
      } catch (err) {
        console.warn("[Chat] preference extraction failed (non-fatal)", {
          personalityId,
          error: String(err?.message || err || "unknown"),
        });
      }
    });

    const responseResult = res.json(responsePayload);
    canonicalTurnStore.transition({
      turnId: canonicalTurnId,
      ownerId: userScopedId,
      nextState: "completed",
      deliveryLifecycle: "completed",
    });
    return responseResult;
  } catch (error) {
    const turnAborted = stream.signal.aborted || error?.name === "AbortError" || error?.isAbort;
    turnOutcome = turnAborted ? "aborted" : "failure";
    if (activeTurnId) {
      canonicalTurnStore.transition({
        turnId: activeTurnId,
        ownerId: activeTurnOwnerId,
        nextState: turnAborted ? "aborted" : "failed",
        deliveryLifecycle: turnAborted ? "cancelled" : "failed",
        reason: turnAborted ? "client_disconnected" : (error?.message || "turn_failed"),
      });
    }
    if (turnAborted) return;
    const textErrorResponse = createTextErrorCanonicalResponse({
      turnId: typeof req.body?.turnId === "string" && req.body.turnId.trim()
        ? req.body.turnId.trim()
        : randomUUID(),
      status: "failed",
      reason: error?.message || "Chat request failed.",
    });
    void textErrorResponse;
    if (stream.fail(error)) {
      return;
    }

    return next(error);
  } finally {
    turnPerformance?.report(turnOutcome);
  }
}

export function createCanonicalTextTurnSnapshot({
  turnId = randomUUID(),
  personalityId,
  userId,
  acceptedAt,
  preparedAt,
  policy,
  conversation,
  affect,
  memory,
  vision,
  temporal,
  cognition,
  capabilities,
} = {}) {
  return createCanonicalTurnSnapshot({
    turnId,
    personalityId,
    userId,
    channel: "text",
    acceptedAt,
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
  });
}

export function chatHistoryHandler(req, res, next) {
  try {
    const personalityId = Number(req.params.id);

    if (!Number.isInteger(personalityId)) {
      return res.status(400).json({ error: "A valid personality id is required." });
    }

    const personality = resolveOwnedPersona(req, res, personalityId);
    if (!personality) return;

    const actor = getAuthenticatedActor(req);
    const userId = actor?.localUserId ?? null;
    const messages = getCanonicalChatHistory(personalityId, userId, 50).map((message) => {
      if (message.role !== "assistant") {
        return {
          ...message,
          displayContent: message.content,
          utterancePlan: {
            rawText: message.content,
            displayText: message.content,
            speechText: message.content,
            isPerformanceOutput: false,
            speechImpulses: null,
            stateSnapshot: null,
          },
          isPerformanceOutput: false,
        };
      }

      const utterancePlan = buildUtterancePlan({ reply: message.content });
      return {
        ...message,
        displayContent: utterancePlan.displayText,
        utterancePlan,
        isPerformanceOutput: utterancePlan.isPerformanceOutput,
      };
    });

    return res.json(messages);
  } catch (error) {
    return next(error);
  }
}
