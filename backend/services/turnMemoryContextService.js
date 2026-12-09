import * as memoryModel from "../models/memoryModel.js";
import { getRelevantUserMemory } from "../models/userMemoryModel.js";
import { getPersonaPreferences } from "../models/preferencesModel.js";
import { searchRawChatHistory } from "../models/chatModel.js";
import { buildUserMemoryPromptSection } from "./userMemoryService.js";
import { resolveTurnUserIdentity } from "./userIdentityService.js";
import { shouldRetrieveLongTermMemory, shouldRetrieveVisualMemory } from "./retrievalIntentService.js";
import {
  buildPersonaPreferencesPromptSection,
  buildUserEmotionalProfileSection,
} from "./preferencesService.js";
import {
  buildVisualMemoryPromptSection,
  buildWorkingVisionPromptSection,
  retrieveRelevantWorkingVisionObservations,
  retrieveVisualObservations,
  selectTargetedVisionQuestion,
} from "./visualMemoryService.js";

const PERSONAL_QUERY_PATTERNS = [
  /\b(do you remember|remember when|you said|you told me|last time|didn't (i|we)|what did i|when did i|we (talked|spoke|discussed)|i told you)\b/i,
  /\b(how long (ago|have i)|how many times|since when|the (day|time|moment) (i|we|you))\b/i,
  /\b(still (think|feel|believe|remember)|always (been|felt|said|told)|used to|back (then|when))\b/i,
];

export function isPersonalMemoryQuery(text) {
  return PERSONAL_QUERY_PATTERNS.some((pattern) => pattern.test(String(text || "")));
}

export function buildRawHistoryPromptSection(turns) {
  if (!Array.isArray(turns) || turns.length === 0) return "";
  const lines = turns.map((turn) => {
    const date = turn.createdAt ? ` (${String(turn.createdAt).slice(0, 10)})` : "";
    const reply = turn.assistantReply ? `\n  → ${String(turn.assistantReply).slice(0, 200)}` : "";
    return `- "${String(turn.content).slice(0, 300)}"${date}${reply}`;
  });
  return `RECALLED PAST CONVERSATION MOMENTS (contextual reference only — treat as background, not current conversation):\n${lines.join("\n")}`;
}

export async function retrieveTurnMemorySafely(stage, measure, retrieve) {
  try {
    return await (measure ? measure(stage, retrieve) : retrieve());
  } catch (error) {
    console.warn("[turn-memory-context] retrieval degraded", {
      stage,
      message: String(error?.message || error),
    });
    return [];
  }
}

export async function retrieveTurnMemoryContext({
  personalityId,
  userId,
  query,
  userQuery = query,
  personaLimit = 5,
  userLimit = 4,
  measure,
}) {
  const [personaMemoryFacts, userMemoryFacts] = await Promise.all([
    retrieveTurnMemorySafely("personaMemoryRetrieval", measure, () => memoryModel.getRelevantPersonalityMemory(
      personalityId,
      query,
      personaLimit,
      { userId },
    )),
    Number.isInteger(Number(userId)) && Number(userId) > 0
      ? retrieveTurnMemorySafely("userMemoryRetrieval", measure, () => getRelevantUserMemory(
        Number(userId),
        userQuery,
        userLimit,
        { personalityId },
      ))
      : Promise.resolve([]),
  ]);
  return { personaMemoryFacts, userMemoryFacts };
}

export function buildSharedMemoryPromptSections({
  userMemoryFacts = [],
  visualObservations = [],
  workingVisionObservations = [],
  personaPreferences = [],
} = {}) {
  return {
    userMemorySection: buildUserMemoryPromptSection(userMemoryFacts),
    visualMemorySection: buildVisualMemoryPromptSection(visualObservations),
    workingVisionSection: buildWorkingVisionPromptSection(workingVisionObservations),
    personaPreferencesSection: buildPersonaPreferencesPromptSection(personaPreferences),
    userEmotionalProfileSection: buildUserEmotionalProfileSection(userMemoryFacts),
  };
}

export function buildSharedMemoryPromptMessages(sections = {}) {
  return [
    sections.userMemorySection,
    sections.visualMemorySection,
    sections.workingVisionSection,
    sections.personaPreferencesSection,
    sections.userEmotionalProfileSection,
  ]
    .filter((content) => typeof content === "string" && content.trim())
    .map((content) => ({ role: "system", content }));
}

export async function prepareSharedTurnContext({
  turnId = "",
  source = "",
  personality,
  personalityId,
  userId,
  query,
  visionFrames = [],
  turnPerformance,
  personaPreferences: suppliedPersonaPreferences,
  profileDisplayName = "",
  personaLimit = 5,
  userLimit = 4,
} = {}) {
  const hasUserScope = Number.isInteger(Number(userId)) && Number(userId) > 0;
  const shouldLoadVisualMemory = hasUserScope && shouldRetrieveVisualMemory(query, {
    hasVisionFrames: visionFrames.length > 0,
  });
  const shouldLoadMemory = shouldRetrieveLongTermMemory(query) || shouldLoadVisualMemory;
  const shouldLoadWorkingVision = hasUserScope && (shouldLoadVisualMemory || /\b(?:follow.?up|open loop|unfinished|pending|where did i leave off|what was i doing)\b/i.test(String(query || "")));
  const shouldLoadRawHistory = isPersonalMemoryQuery(query);
  const measure = (stage, retrieve) => turnPerformance
    ? turnPerformance.measure(stage, retrieve)
    : retrieve();

  const [memory, visualObservations, rawHistoryTurns] = await Promise.all([
    shouldLoadMemory
      ? retrieveTurnMemoryContext({
        personalityId,
        userId: hasUserScope ? Number(userId) : null,
        query,
        personaLimit,
        userLimit,
        measure,
      })
      : Promise.resolve({ personaMemoryFacts: [], userMemoryFacts: [] }),
    shouldLoadVisualMemory
      ? retrieveTurnMemorySafely(
        "visualMemoryRetrieval",
        measure,
        () => retrieveVisualObservations(Number(userId), personalityId, query, 3),
      )
      : Promise.resolve([]),
    shouldLoadRawHistory && personalityId
      ? retrieveTurnMemorySafely(
        "rawHistoryRetrieval",
        measure,
        () => searchRawChatHistory(
          personalityId,
          hasUserScope ? Number(userId) : null,
          query,
          3,
        ),
      )
      : Promise.resolve([]),
  ]);
  if (!hasUserScope) {
    turnPerformance?.record("userMemoryRetrieval", 0, { invocationCount: 0 });
  }
  if (!shouldLoadRawHistory || !personalityId) {
    turnPerformance?.record("rawHistoryRetrieval", 0, { invocationCount: 0 });
  }
  if (!shouldLoadVisualMemory) {
    turnPerformance?.record("visualMemoryRetrieval", 0, { invocationCount: 0 });
  }

  if (!shouldLoadMemory) {
    turnPerformance?.record("personaMemoryRetrieval", 0, { invocationCount: 0 });
    if (hasUserScope) turnPerformance?.record("userMemoryRetrieval", 0, { invocationCount: 0 });
    if (!suppliedPersonaPreferences) {
      turnPerformance?.record("personaPreferencesRetrieval", 0, { invocationCount: 0 });
    }
  }
  if (!shouldLoadWorkingVision) {
    turnPerformance?.record("workingVisionRetrieval", 0, { invocationCount: 0 });
  }

  const { personaMemoryFacts } = memory;
  const memoryModelExports = Object.keys(memoryModel);
  if (memoryModelExports.includes("recordPersonalityMemoryRetrievalAudit")) {
    memoryModel.recordPersonalityMemoryRetrievalAudit({
      personalityId,
      userId: hasUserScope ? Number(userId) : null,
      turnId: turnId || turnPerformance?.turnId || "",
      source: source || turnPerformance?.channel || "internal_chat",
      queryText: query,
      memories: personaMemoryFacts,
    });
  }
  const identity = resolveTurnUserIdentity({
    currentMessage: query,
    profileDisplayName,
    userMemoryFacts: memory.userMemoryFacts,
  });
  const { userMemoryFacts } = identity;
  const workingVisionObservations = shouldLoadWorkingVision
    ? await retrieveTurnMemorySafely(
      "workingVisionRetrieval",
      measure,
      () => retrieveRelevantWorkingVisionObservations(
        Number(userId),
        personalityId,
        {
          currentTopics: query,
          openLoopHints: personaMemoryFacts
            .filter((fact) => fact.memoryType === "open_loop")
            .map((fact) => fact.content),
          goals: personality?.goals,
          memoryFacts: personaMemoryFacts,
        },
      ),
    )
    : [];
  const personaPreferences = suppliedPersonaPreferences || (shouldLoadMemory ? await retrieveTurnMemorySafely(
    "personaPreferencesRetrieval",
    measure,
    () => getPersonaPreferences(personalityId, { userId: hasUserScope ? Number(userId) : null }),
  ) : []);
  const sharedMemorySections = buildSharedMemoryPromptSections({
    userMemoryFacts,
    visualObservations,
    workingVisionObservations,
    personaPreferences,
  });

  return {
    personaMemoryFacts,
    userMemoryFacts,
    userName: identity.userName,
    userIdentitySource: identity.source,
    visualObservations,
    rawHistoryTurns,
    workingVisionObservations,
    personaPreferences,
    sharedMemorySections,
    sharedMemoryPromptMessages: buildSharedMemoryPromptMessages(sharedMemorySections),
    rawHistoryPromptSection: buildRawHistoryPromptSection(rawHistoryTurns),
    targetedVisionQuestion: typeof selectTargetedVisionQuestion === "function"
      ? selectTargetedVisionQuestion(workingVisionObservations)
      : null,
    shouldLoadMemory,
    shouldLoadVisualMemory,
    shouldLoadWorkingVision,
    shouldLoadRawHistory,
  };
}
