import { getAllPersonalities } from "../models/personalityModel.js";
import {
  cognitiveShadowPersonalityId,
  influenceApplyAuthorizedFor,
  influencePilotPersonalityId,
  isCognitiveCouncilEnabled,
  isInfluenceApplyEnabled,
  isMemoryCouncilApplyEnabled,
  isMemoryCouncilEnabled,
  memoryApplyAuthorizedFor,
  memoryPilotPersonalityId,
  memoryShadowPersonalityId,
} from "./dualRegulatorFlags.js";
import { getLiveRegulatorStore } from "./dualRegulatorLiveStore.js";
import { selectMemoryCandidates, memoryReviewDue } from "./memoryCandidateSelection.js";
import { runMemoryReview } from "./memoryCouncilService.js";
import { deriveCognitiveSignals, cognitiveReviewDue, runCognitiveReview } from "./cognitiveCouncilService.js";
import { generateChatCompletion, isLlmConfigured } from "./llmService.js";

const TICK_MS = 60 * 60 * 1000;
let memoryTimer = null;
let cognitiveTimer = null;
let memoryRunning = false;
let cognitiveRunning = false;

async function complete({ system, user }) {
  const result = await generateChatCompletion([
    { role: "system", content: system },
    { role: "user", content: user },
  ]);
  return result?.reply || "";
}

function warnGate(label, code, reason, warn) {
  const write = warn || ((message, detail) => console.warn(message, detail));
  write(`[${label}] ${code}`, { reason });
}

function evaluationScope(label, configuredId, loadedIds, warn) {
  const closed = configuredId == null || !loadedIds.has(configuredId);
  if (closed) {
    warnGate(
      label,
      "shadow_closed",
      configuredId == null ? "invalid_or_missing" : "unknown_personality",
      warn,
    );
  }
  return { closed, id: configuredId };
}

export async function runMemoryCouncilTick(now = Date.now(), dependencies = {}) {
  if (memoryRunning) return { skipped: true, reason: "already_running" };
  const llmReady = dependencies.isLlmConfigured || isLlmConfigured;
  if (!llmReady()) return { skipped: true, reason: "llm_not_configured", calledModel: false };
  memoryRunning = true;
  try {
    const store = dependencies.store || getLiveRegulatorStore();
    const listPersonalities = dependencies.listPersonalities || getAllPersonalities;
    const personalities = listPersonalities();
    const llm = dependencies.llm || complete;
    const results = [];
    const loadedIds = new Set(personalities.map((personality) => Number(personality.id)));
    const configuredPilotId = memoryPilotPersonalityId();
    const shadow = evaluationScope(
      "MemoryCouncil",
      memoryShadowPersonalityId(),
      loadedIds,
      dependencies.warn,
    );
    let pilotClosed = false;
    if (isMemoryCouncilApplyEnabled() && (configuredPilotId == null || !loadedIds.has(configuredPilotId))) {
      warnGate(
        "MemoryCouncil",
        "pilot_closed",
        configuredPilotId == null ? "invalid_or_missing" : "unknown_personality",
        dependencies.warn,
      );
      pilotClosed = true;
    }
    if (shadow.closed) {
      return {
        skipped: false,
        results: personalities.map((personality) => ({
          personalityId: personality.id,
          skipped: true,
          calledModel: false,
          reason: "shadow_closed",
        })),
        pilotClosed,
        shadowClosed: true,
      };
    }
    for (const personality of personalities) {
      if (Number(personality.id) !== shadow.id) {
        results.push({
          personalityId: personality.id,
          skipped: true,
          calledModel: false,
          reason: "outside_shadow_scope",
        });
        continue;
      }
      const memories = store.listMemories(personality.id);
      const candidates = selectMemoryCandidates(memories, now);
      const lastReviewAt = store.lastMemoryReviewAt(personality.id);
      if (!memoryReviewDue({ lastReviewAt, now, candidates })) {
        results.push({ personalityId: personality.id, skipped: true, calledModel: false });
        continue;
      }
      const gate = memoryApplyAuthorizedFor(personality.id);
      results.push(await runMemoryReview({
        store,
        personalityId: personality.id,
        candidates,
        now,
        llm,
        apply: Boolean(gate.apply && loadedIds.has(gate.pilotId)),
      }));
    }
    return { skipped: false, results, pilotClosed, shadowClosed: false };
  } finally {
    memoryRunning = false;
  }
}

export async function runCognitiveCouncilTick(now = Date.now(), dependencies = {}) {
  if (cognitiveRunning) return { skipped: true, reason: "already_running" };
  const llmReady = dependencies.isLlmConfigured || isLlmConfigured;
  if (!llmReady()) return { skipped: true, reason: "llm_not_configured", calledModel: false };
  cognitiveRunning = true;
  try {
    const store = dependencies.store || getLiveRegulatorStore();
    const listPersonalities = dependencies.listPersonalities || getAllPersonalities;
    const personalities = listPersonalities();
    const llm = dependencies.llm || complete;
    const results = [];
    const loadedIds = new Set(personalities.map((personality) => Number(personality.id)));
    const configuredPilotId = influencePilotPersonalityId();
    const shadow = evaluationScope(
      "CognitiveCouncil",
      cognitiveShadowPersonalityId(),
      loadedIds,
      dependencies.warn,
    );
    let pilotClosed = false;
    if (isInfluenceApplyEnabled() && (configuredPilotId == null || !loadedIds.has(configuredPilotId))) {
      warnGate(
        "CognitiveCouncil",
        "pilot_closed",
        configuredPilotId == null ? "invalid_or_missing" : "unknown_personality",
        dependencies.warn,
      );
      pilotClosed = true;
    }
    if (shadow.closed) {
      return {
        skipped: false,
        results: personalities.map((personality) => ({
          personalityId: personality.id,
          skipped: true,
          calledModel: false,
          reason: "shadow_closed",
        })),
        pilotClosed,
        shadowClosed: true,
      };
    }
    for (const personality of personalities) {
      if (Number(personality.id) !== shadow.id) {
        results.push({
          personalityId: personality.id,
          skipped: true,
          calledModel: false,
          reason: "outside_shadow_scope",
        });
        continue;
      }
      const memories = store.listMemories(personality.id);
      const influences = store.listInfluences(personality.id);
      const lastReviewAt = store.lastCognitiveReviewAt(personality.id);
      const sinceMs = lastReviewAt ? Date.parse(lastReviewAt) : now - (3 * 60 * 60 * 1000);
      const signals = deriveCognitiveSignals({ memories, influences, sinceMs, now });
      if (!cognitiveReviewDue({ lastReviewAt, now, signals })) {
        results.push({ personalityId: personality.id, skipped: true, calledModel: false });
        continue;
      }
      const tendencies = [...new Set(memories
        .filter((memory) => memory.memoryType === "open_loop" || memory.memoryType === "reflection")
        .map((memory) => String(memory.content || "").slice(0, 80))
        .filter(Boolean))];
      const gate = influenceApplyAuthorizedFor(personality.id);
      results.push(await runCognitiveReview({
        store,
        personalityId: personality.id,
        now,
        llm,
        apply: Boolean(gate.apply && loadedIds.has(gate.pilotId)),
        signals,
        lastReviewAt,
        allowedSubjects: tendencies,
        bundle: {
          tendencies,
          openLoopCount: memories.filter((memory) => memory.memoryType === "open_loop").length,
          deliveryCount: memories.filter((memory) => memory.memoryType === "reach_out_delivery").length,
        },
      }));
    }
    return { skipped: false, results, pilotClosed, shadowClosed: false };
  } finally {
    cognitiveRunning = false;
  }
}

export function startDualRegulatorSchedulers() {
  const status = {
    memoryCouncil: isMemoryCouncilEnabled(),
    cognitiveCouncil: isCognitiveCouncilEnabled(),
    memoryApply: isMemoryCouncilApplyEnabled(),
    influenceApply: isInfluenceApplyEnabled(),
    memoryPilotId: memoryPilotPersonalityId(),
    influencePilotId: influencePilotPersonalityId(),
    memoryShadowId: memoryShadowPersonalityId(),
    cognitiveShadowId: cognitiveShadowPersonalityId(),
  };
  if (status.memoryCouncil && !memoryTimer) {
    memoryTimer = setInterval(() => {
      runMemoryCouncilTick().catch((error) => {
        console.warn("[MemoryCouncil] tick failed:", error?.message || error);
      });
    }, TICK_MS);
    if (typeof memoryTimer.unref === "function") memoryTimer.unref();
  }
  if (status.cognitiveCouncil && !cognitiveTimer) {
    cognitiveTimer = setInterval(() => {
      runCognitiveCouncilTick().catch((error) => {
        console.warn("[CognitiveCouncil] tick failed:", error?.message || error);
      });
    }, TICK_MS);
    if (typeof cognitiveTimer.unref === "function") cognitiveTimer.unref();
  }
  return status;
}

export function stopDualRegulatorSchedulers() {
  if (memoryTimer) clearInterval(memoryTimer);
  if (cognitiveTimer) clearInterval(cognitiveTimer);
  memoryTimer = null;
  cognitiveTimer = null;
}
