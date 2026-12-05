import { getRelevantPersonalityMemory } from "../models/memoryModel.js";
import { getRelevantUserMemory } from "../models/userMemoryModel.js";
import { buildUserMemoryPromptSection } from "./userMemoryService.js";
import {
  buildPersonaPreferencesPromptSection,
  buildUserEmotionalProfileSection,
} from "./preferencesService.js";
import {
  buildVisualMemoryPromptSection,
  buildWorkingVisionPromptSection,
} from "./visualMemoryService.js";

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
    retrieveTurnMemorySafely("personaMemoryRetrieval", measure, () => getRelevantPersonalityMemory(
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
