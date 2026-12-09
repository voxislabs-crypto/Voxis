import { pruneMemory } from "../models/memoryModel.js";
import { extractMemoryFacts } from "./llmService.js";
import { stageMemoryCandidate } from "./memoryCandidateService.js";

export const PERSONALITY_MEMORY_LIMIT = 50;

// Shared personality-memory extraction and candidate staging for text and voice turns.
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
  userId,
  sourceOccurredAt = null,
  signal = null,
}) {
  const scopedUserId = Number(userId);
  if (!Number.isInteger(scopedUserId) || scopedUserId <= 0 || signal?.aborted) return [];

  const newFacts = await extractMemoryFacts({
    personality,
    recentMessages: [
      { role: "user", content: userMessage },
      { role: "assistant", content: assistantReply },
    ],
    existingFacts,
  });

  if (signal?.aborted) return [];
  let compatibilityWrites = 0;
  const turnId = typeof sourceTurnId === "string" && sourceTurnId.trim()
    ? sourceTurnId.trim()
    : null;

  for (const fact of newFacts) {
    if (signal?.aborted) break;
    const staged = stageMemoryCandidate({
      targetType: "personality",
      targetId: personalityId,
      content: fact.content,
      memoryType: fact.memoryType,
      importance: fact.importance,
      sourceModality,
      sourceTurnId: turnId,
      scopeType: "persona_user",
      scopePersonalityId: Number(personalityId),
      scopeUserId: scopedUserId,
      sourceOccurredAt,
      extractorName: "llmService.extractMemoryFacts",
      extractorVersion: "1",
      confidence: null,
      provenanceClass: "inferred",
      evidenceSummary: turnId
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
