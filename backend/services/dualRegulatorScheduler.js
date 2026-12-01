import { getAllPersonalities } from "../models/personalityModel.js";
import { isCognitiveCouncilEnabled, isMemoryCouncilEnabled, isMemoryCouncilApplyEnabled, isInfluenceApplyEnabled } from "./dualRegulatorFlags.js";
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

export async function runMemoryCouncilTick(now = Date.now()) {
  if (memoryRunning) return { skipped: true, reason: "already_running" };
  if (!isLlmConfigured()) return { skipped: true, reason: "llm_not_configured", calledModel: false };
  memoryRunning = true;
  try {
    const store = getLiveRegulatorStore();
    const personalities = getAllPersonalities();
    const results = [];
    for (const personality of personalities) {
      const memories = store.listMemories(personality.id);
      const candidates = selectMemoryCandidates(memories, now);
      const lastReviewAt = store.lastMemoryReviewAt(personality.id);
      if (!memoryReviewDue({ lastReviewAt, now, candidates })) {
        results.push({ personalityId: personality.id, skipped: true, calledModel: false });
        continue;
      }
      results.push(await runMemoryReview({
        store,
        personalityId: personality.id,
        candidates,
        now,
        llm: complete,
        apply: isMemoryCouncilApplyEnabled(),
      }));
    }
    return { skipped: false, results };
  } finally {
    memoryRunning = false;
  }
}

export async function runCognitiveCouncilTick(now = Date.now()) {
  if (cognitiveRunning) return { skipped: true, reason: "already_running" };
  if (!isLlmConfigured()) return { skipped: true, reason: "llm_not_configured", calledModel: false };
  cognitiveRunning = true;
  try {
    const store = getLiveRegulatorStore();
    const personalities = getAllPersonalities();
    const results = [];
    for (const personality of personalities) {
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
      results.push(await runCognitiveReview({
        store,
        personalityId: personality.id,
        now,
        llm: complete,
        apply: isInfluenceApplyEnabled(),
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
    return { skipped: false, results };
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
