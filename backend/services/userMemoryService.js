import { extractUserEmotionalPreferences } from "./preferencesService.js";
import { stageMemoryCandidate } from "./memoryCandidateService.js";
import { hasPotentialPii } from "./memoryPrivacy.js";
import { extractExplicitUserName } from "./userIdentityService.js";

function provenancePromptLabel(memory) {
  if (memory?.provenanceClass === "inferred") return "; inferred, not user-verified";
  if (memory?.provenanceClass === "unknown") return "; provenance unknown";
  return "";
}

function normalizeWhitespace(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

export function extractUserMemoriesFromMessage(message) {
  const text = normalizeWhitespace(message);
  if (!text || hasPotentialPii(text)) {
    return [];
  }

  const lower = text.toLowerCase();
  const candidates = [];

  const name = extractExplicitUserName(text);
  if (name && !/^(?:not|unknown|n\/a)$/i.test(name)) {
    candidates.push({
      memoryType: "identity",
      content: `User's name is ${normalizeWhitespace(name)}`,
      importance: 10,
      provenanceClass: "explicit",
    });
  }

  const likeMatch = text.match(/\bi\s+(?:really\s+)?(?:like|love|enjoy|prefer)\s+(.+?)(?:[.!?]|$)/i);
  if (likeMatch?.[1]) {
    candidates.push({
      memoryType: "preference",
      content: `User likes ${normalizeWhitespace(likeMatch[1]).replace(/[.!?]+$/, "")}`,
      importance: 7,
      provenanceClass: "explicit",
    });
  }

  const dislikeMatch = text.match(/\bi\s+(?:do\s+not|don't|dislike|hate)\s+(.+?)(?:[.!?]|$)/i);
  if (dislikeMatch?.[1]) {
    candidates.push({
      memoryType: "preference",
      content: `User dislikes ${normalizeWhitespace(dislikeMatch[1]).replace(/[.!?]+$/, "")}`,
      importance: 7,
      provenanceClass: "explicit",
    });
  }

  const favoriteMatch = text.match(/\bmy\s+favorite\s+(.+?)\s+is\s+(.+?)(?:[.!?]|$)/i);
  if (favoriteMatch?.[1] && favoriteMatch?.[2]) {
    candidates.push({
      memoryType: "preference",
      content: `User's favorite ${normalizeWhitespace(favoriteMatch[1])} is ${normalizeWhitespace(favoriteMatch[2]).replace(/[.!?]+$/, "")}`,
      importance: 8,
      provenanceClass: "explicit",
    });
  }

  const identityMatch = text.match(/\bi\s+am\s+(.+?)(?:[.!?]|$)/i);
  if (identityMatch?.[1]) {
    const statement = normalizeWhitespace(identityMatch[1]).replace(/[.!?]+$/, "");
    if (statement && !/(\d{1,2}\s*(?:years?\s*old|yo))/.test(lower)) {
      candidates.push({
        memoryType: "fact",
        content: `User says they are ${statement}`,
        importance: 5,
        provenanceClass: "explicit",
      });
    }
  }

  const longTermGoalMatch = text.match(/\bi\s+want\s+to\s+(.+?)(?:[.!?]|$)/i);
  if (longTermGoalMatch?.[1]) {
    candidates.push({
      memoryType: "long_term_goal",
      content: `User wants to ${normalizeWhitespace(longTermGoalMatch[1]).replace(/[.!?]+$/, "")}`,
      importance: 6,
      provenanceClass: "explicit",
    });
  }

  // Merge richer emotional preference patterns from preferencesService.
  const emotionalCandidates = extractUserEmotionalPreferences(text);
  for (const item of emotionalCandidates) {
    // Avoid duplicates: skip if the same core phrase is already captured.
    const alreadyCovered = candidates.some(
      (c) => c.content.toLowerCase().includes(item.content.toLowerCase().slice(5, 40)),
    );
    if (!alreadyCovered) {
      candidates.push({ ...item, provenanceClass: "inferred" });
    }
  }

  return candidates
    .map((item) => ({
      ...item,
      content: normalizeWhitespace(item.content),
    }))
    .filter((item) => item.content && !hasPotentialPii(item.content))
    .slice(0, 4);
}

export function stageExtractedUserMemoryCandidates({
  userId,
  personalityId,
  message,
  sourceModality = "text",
  sourceTurnId,
  sourceOccurredAt = null,
} = {}) {
  const numericUserId = Number(userId);
  const numericPersonalityId = Number(personalityId);
  if (
    !Number.isInteger(numericUserId) || numericUserId <= 0
    || !Number.isInteger(numericPersonalityId) || numericPersonalityId <= 0
  ) return [];
  const turnId = typeof sourceTurnId === "string" && sourceTurnId.trim()
    ? sourceTurnId.trim()
    : null;

  return extractUserMemoriesFromMessage(message).map((item) => {
    const candidate = stageMemoryCandidate({
      targetType: "user",
      targetId: numericUserId,
      content: item.content,
      memoryType: item.memoryType,
      importance: item.importance,
      sourceModality,
      sourceTurnId: turnId,
      scopeType: "persona_user",
      scopePersonalityId: numericPersonalityId,
      scopeUserId: numericUserId,
      sourceOccurredAt,
      extractorName: "userMemoryService",
      extractorVersion: "1",
      confidence: null,
      provenanceClass: item.provenanceClass === "inferred" ? "inferred" : "explicit",
      evidenceSummary: turnId
        ? `Extracted from user ${sourceModality} turn ${turnId}.`
        : `Extracted from user ${sourceModality} input; source turn provenance is unavailable.`,
    });
    return { ...item, candidate };
  });
}

export function buildUserMemoryPromptSection(userMemories = []) {
  if (!Array.isArray(userMemories) || !userMemories.length) {
    return "";
  }

  const identities = userMemories
    .filter((memory) => String(memory?.memoryType || "").trim().toLowerCase() === "identity")
    .slice(0, 2)
    .map((memory) => {
      const sourceDate = String(memory.sourceOccurredAt || "").slice(0, 10);
      const learned = /^\d{4}-\d{2}-\d{2}$/.test(sourceDate) ? ` (learned ${sourceDate})` : "";
      return `- ${memory.content}${learned}`;
    });
  const lines = userMemories
    .filter((memory) => String(memory?.memoryType || "").trim().toLowerCase() !== "identity")
    .slice(0, 5)
    .map((memory) => {
      const sourceDate = String(memory.sourceOccurredAt || "").slice(0, 10);
      const learned = /^\d{4}-\d{2}-\d{2}$/.test(sourceDate) ? ` (learned ${sourceDate})` : "";
      return `- [${memory.memoryType}${provenancePromptLabel(memory)}]${learned} ${memory.content}`;
    })
    .join("\n");

  const sections = [];
  if (identities.length) {
    sections.push([
      "== USER IDENTITY ==",
      "Explicitly stated user identity facts. Use the name naturally when appropriate, and accept a correction from the user.",
      ...identities,
    ].join("\n"));
  }
  if (lines) {
    sections.push([
      "== USER CONTEXT ==",
      "Remembered user preferences and claims from prior conversations; they may have changed:",
      lines,
      "Use these only when relevant; prefer newer conversation and ask when current status is unclear.",
    ].join("\n"));
  }
  return sections.join("\n\n");
}
