import { createChatMessage, embedChatMessageAsync, getRecentChatMessagesForUser } from "../models/chatModel.js";
import { getPersonalityById } from "../models/personalityModel.js";
import { getRelevantPersonalityMemory } from "../models/memoryModel.js";
import { getRelevantUserMemory } from "../models/userMemoryModel.js";
import {
  buildPersonaPromptPackage,
  generateChatCompletionWithMeta,
} from "../services/llmService.js";
import { buildUserMemoryPromptSection } from "../services/userMemoryService.js";
import {
  captureStructuredVisionObservations,
  buildVisualMemoryPromptSection,
  buildWorkingVisionPromptSection,
  retrieveRelevantWorkingVisionObservations,
  retrieveVisualObservations,
  selectTargetedVisionQuestion,
} from "../services/visualMemoryService.js";
import { buildInteractionCoreContext, buildInteractionCorePromptSection } from "../services/interactionCoreService.js";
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

const MAX_MESSAGES = 40;
const MAX_MESSAGE_CHARS = 16000;
const MAX_EXTRA_CHARS = 24000;
const MEMORY_RETRIEVAL_LIMIT = 5;
const VOICE_HISTORY_LIMIT = 10;
const ALLOWED_ROLES = new Set(["system", "user", "assistant"]);

function mergeVoiceHistory(stored, messages) {
  const prior = messages.slice(0, -1);
  let overlapStart = -1;
  let overlapLength = 0;
  for (let start = 0; start < prior.length; start += 1) {
    for (let length = Math.min(stored.length, prior.length - start); length > overlapLength; length -= 1) {
      const match = stored.slice(-length).every((item, index) => (
        item.role === prior[start + index].role && item.content === prior[start + index].content
      ));
      if (match) {
        overlapStart = start;
        overlapLength = length;
        break;
      }
    }
  }
  const earlier = overlapStart < 0
    ? stored
    : overlapStart === 0 ? stored.slice(0, stored.length - overlapLength) : [];
  return [...earlier, ...messages];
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

function normalizeMessages(rawMessages) {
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

function normalizeExtraContext(body) {
  const raw = body?.extraContext ?? body?.systemAppend ?? "";
  if (raw != null && typeof raw !== "string") {
    return { error: "extraContext must be a string." };
  }
  const extraContext = String(raw || "").trim();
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

  const normalizedMessages = normalizeMessages(req.body?.messages);
  if (normalizedMessages.error) {
    return { ok: false, status: 400, error: normalizedMessages.error };
  }

  const normalizedExtra = normalizeExtraContext(req.body);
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
    messages = mergeVoiceHistory(stored, messages);
  }

  let memoryFacts = [];
  try {
    memoryFacts = await getRelevantPersonalityMemory(
      personalityId,
      queryText,
      MEMORY_RETRIEVAL_LIMIT,
    );
  } catch (error) {
    console.warn("[internal-chat] memory retrieval skipped", {
      message: String(error?.message || error),
    });
  }

  let userMemoryFacts = [];
  let visualObservations = [];
  let workingVisionObservations = [];
  if (moodUserId) {
    if (visionFrames.length > 0) {
      await captureStructuredVisionObservations({
        frames: visionFrames,
        userId: moodUserId,
        personalityId,
      });
    }
    try {
      userMemoryFacts = await getRelevantUserMemory(moodUserId, queryText, 4);
    } catch (error) {
      console.warn("[internal-chat] user memory retrieval skipped", {
        message: String(error?.message || error),
      });
    }
    try {
      visualObservations = await retrieveVisualObservations(moodUserId, personalityId, queryText, 3);
    } catch (error) {
      console.warn("[internal-chat] visual memory retrieval skipped", {
        message: String(error?.message || error),
      });
    }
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
    userName: "",
    userContext,
    responseStrategy,
    interactionCore,
  };
  const promptPackage = buildPersonaPromptPackage(
    personality,
    memoryFacts,
    queryText,
    promptOptions,
  );
  const llmMessages = buildInternalChatMessages({
    prompt: promptPackage.prompt,
    extraContext,
    moodFragment: moodToPromptFragment(moodState, moodBaseline),
    userMemorySection: buildUserMemoryPromptSection(userMemoryFacts),
    visualMemorySection: [
      buildVisualMemoryPromptSection(visualObservations),
      buildWorkingVisionPromptSection(workingVisionObservations),
    ].filter(Boolean).join("\n\n"),
    messages,
    visionFrames,
  });
  if (!llmMessages) {
    return { ok: false, status: 400, error: "Vision frames require a user message." };
  }
  llmMessages.unshift({ role: "system", content: buildInteractionCorePromptSection(interactionCore) });

  return {
    ok: true,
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
    generationOptions: {
      temperature: normalizedTemperature.temperature,
      maxTokens: responseStrategy?.maxTokensHint ?? null,
    },
  };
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
  // Visual-turn replies stay in the rolling chat transcript, not extracted persona memory.
  if (!prepared.visionFramesAttached) {
    setImmediate(() => {
      writeExtractedPersonalityMemories({
        personality: prepared.personality,
        personalityId: prepared.personalityId,
        userMessage: prepared.queryText,
        assistantReply: reply,
        existingFacts: prepared.memoryFacts,
      }).catch((error) => {
        console.warn("[internal-chat] memory extraction failed (non-fatal)", {
          personalityId: prepared.personalityId,
          error: String(error?.message || error || "unknown"),
        });
      });
    });
  }
}

// Non-streaming personality turn for a local orchestrator.
// Reads the current persona, memory, and mood into the prompt.
// Does not add residual or micro-variation.
// Council and the live call both step mood, run the user-context layers, and classify reply length.
// Chat history, personality-memory extraction, and the mood fields on the JSON stay on the live call (req.advanceMood).
// A council fanout still does not write the user transcript.
export async function internalChatHandler(req, res, next) {
  try {
    const prepared = await prepareInternalChatTurn(req);
    if (!prepared.ok) {
      return res.status(prepared.status).json({ error: prepared.error });
    }
    req.onPrepared?.(prepared);

    const llmStartedAt = voiceMonotonicNow();
    let llmDurationMs = 0;
    let llmOutcome = "success";
    let generation = null;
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
    const text = String(generation?.reply || "").trim();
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
    const status = Number(error?.statusCode || error?.status);
    if (Number.isInteger(status) && status >= 400 && status < 600) {
      return res.status(status).json({
        error: error.message || "Internal chat failed.",
      });
    }
    return next(error);
  }
}
