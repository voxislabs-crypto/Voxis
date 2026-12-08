import { pruneMemory } from "../models/memoryModel.js";
import { extractMemoryFacts } from "./llmService.js";
import { stageMemoryCandidate } from "./memoryCandidateService.js";

export const PERSONALITY_MEMORY_LIMIT = 50;

// Same personality-memory write the text chat uses after a reply.
// Callers keep user-memory extraction, preference extraction, residual notes,
// and micro-variation on their own paths.
export async function writeExtractedPersonalityMemories({
  personality,
  personalityId,
  userMessage,
  assistantReply,
  existingFacts = [],
  memoryLimit = PERSONALITY_MEMORY_LIMIT,
  sourceModality = "text",
  sourceTurnId,
  affectSnapshot = null,
}) {
  const newFacts = await extractMemoryFacts({
    personality,
    recentMessages: [
      { role: "user", content: userMessage },
      { role: "assistant", content: assistantReply },
    ],
    existingFacts,
  });

  let compatibilityWrites = 0;
  const turnId = typeof sourceTurnId === "string" && sourceTurnId.trim()
    ? sourceTurnId.trim()
    : null;
  const affect = affectSnapshot && typeof affectSnapshot === "object"
    && ["valence", "arousal", "dominance"].every((key) => typeof affectSnapshot[key] === "number"
      && Number.isFinite(affectSnapshot[key]) && affectSnapshot[key] >= -1 && affectSnapshot[key] <= 1)
    ? {
      schemaVersion: 1,
      valence: Number(affectSnapshot.valence),
      arousal: Number(affectSnapshot.arousal),
      dominance: Number(affectSnapshot.dominance),
      capturedAt: typeof affectSnapshot.affectUpdatedAt === "string"
        ? affectSnapshot.affectUpdatedAt
        : new Date().toISOString(),
      source: sourceModality,
      turnId,
      moodLabel: typeof personality?.mood === "string" ? personality.mood : null,
      emotionalState: affectSnapshot.emotionalState && typeof affectSnapshot.emotionalState === "object"
        ? {
          active: Boolean(affectSnapshot.emotionalState.active),
          archetype: affectSnapshot.emotionalState.archetype || null,
          signal: affectSnapshot.emotionalState.signal || null,
          emotionFamily: affectSnapshot.emotionalState.emotionFamily || null,
          intensity: Number.isFinite(Number(affectSnapshot.emotionalState.intensity))
            ? Number(affectSnapshot.emotionalState.intensity)
            : null,
          carryoverTurnsRemaining: Number.isFinite(Number(affectSnapshot.emotionalState.carryoverTurnsRemaining))
            ? Number(affectSnapshot.emotionalState.carryoverTurnsRemaining)
            : null,
        }
        : null,
      stress: Number.isFinite(Number(affectSnapshot.stress)) ? Number(affectSnapshot.stress) : null,
    }
    : null;

  for (const fact of newFacts) {
    const staged = stageMemoryCandidate({
      targetType: "personality",
      targetId: personalityId,
      content: fact.content,
      memoryType: fact.memoryType,
      importance: fact.importance,
      sourceModality,
      sourceTurnId: turnId,
      affectSnapshot: affect,
      extractorName: "llmService.extractMemoryFacts",
      extractorVersion: "1",
      confidence: null,
      provenanceClass: typeof fact.evidence === "string" && fact.evidence.trim() ? "explicit" : "inferred",
      evidenceSummary: typeof fact.evidence === "string" && fact.evidence.trim()
        ? `Exact user-stated evidence: "${fact.evidence.trim().slice(0, 500)}"`
        : turnId
        ? `Extracted from ${sourceModality} turn ${turnId} and existing persona memory context.`
        : `Extracted from ${sourceModality} input; source turn provenance is unavailable.`,
    });
    if (staged.lifecycleStatus === "compatibility_bypassed") {
      compatibilityWrites += 1;
    }
  }

  if (compatibilityWrites > 0) {
    pruneMemory(personalityId, memoryLimit);
  }

  return newFacts;
}
