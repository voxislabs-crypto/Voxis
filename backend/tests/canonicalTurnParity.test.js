import { describe, expect, it } from "vitest";
import { createCanonicalTextTurnSnapshot } from "../controllers/chatController.js";
import { createCanonicalInternalTurnSnapshot } from "../controllers/internalChatController.js";

const resolvedContext = {
  policy: { activeMode: "normal", userId: 7 },
  conversation: {
    history: [{ role: "user", content: "Earlier turn" }],
    currentMessage: "How are you?",
    rawRecallTurns: [{ content: "We spoke yesterday.", assistantReply: "I remember." }],
  },
  affect: {
    mood: {
      valence: 0.2,
      emotionalState: {
        appraisal: { cue: "warmth", continuity: "continuing" },
        carryoverTurnsRemaining: 3,
      },
    },
    baseline: { valence: 0.1 },
    userAffect: { valence: 0.3, intent: "connect" },
    appraisal: { cue: "warmth", continuity: "continuing" },
    appraisalComputedAt: "2026-12-04T12:00:00.000Z",
    carryoverTurnsRemaining: 3,
  },
  memory: {
    personaFacts: [{ content: "likes rain", importance: 5 }],
    userFacts: [{ content: "lives nearby", importance: 4 }],
  },
  vision: {
    observations: [{ scene: "desk" }],
    workingObservations: [{ scene: "mug" }],
    targetedQuestion: null,
    attachedFrameCount: 1,
  },
  temporal: { period: "morning", timeZone: "UTC" },
  cognition: {
    responseStrategy: { length: "brief", maxTokensHint: 200 },
    interactionCore: {
      mode: "mixed",
      grounding: "A desk is visible.",
      interruptionContext: "voice-only detail",
      interactionPolicy: {
        allowVisionQuestion: true,
        allowInterruptReconcile: true,
        personaFrameOverlaysReality: true,
        userIsAlwaysReal: true,
        realityOverlayEnabled: true,
        maxCharacterTheatricality: 0.45,
        preferDirectness: true,
      },
      constraints: [
        "Do not invent real-world facts.",
        "Respect interruptions; do not assume an interrupted reply was fully delivered.",
      ],
    },
  },
  capabilities: { visionQuestion: true },
};

describe("canonical turn context parity", () => {
  it("keeps shared context equivalent and channel metadata distinct", () => {
    const textTurn = createCanonicalTextTurnSnapshot({
      turnId: "text-context-001",
      personalityId: 42,
      userId: 7,
      ...resolvedContext,
    });
    const voiceTurn = createCanonicalInternalTurnSnapshot({
      turnId: "voice-context-001",
      personalityId: 42,
      userId: 7,
      channel: "voice",
      ...resolvedContext,
      channelContext: {
        interruption: { reconciliationEnabled: true, context: "voice-only detail" },
      },
    });

    expect(textTurn.context).toEqual(voiceTurn.context);
    expect(textTurn.context.affect).toMatchObject({
      appraisal: { cue: "warmth", continuity: "continuing" },
      appraisalComputedAt: "2026-12-04T12:00:00.000Z",
    });
    expect(textTurn.identity).toEqual(voiceTurn.identity);
    expect(textTurn.turn).toMatchObject({ turnId: "text-context-001", channel: "text" });
    expect(voiceTurn.turn).toMatchObject({ turnId: "voice-context-001", channel: "voice" });
    expect(textTurn.channelContext).toEqual({});
    expect(voiceTurn.channelContext.interruption.reconciliationEnabled).toBe(true);
    expect(textTurn.context.cognition.interactionCore.interactionPolicy)
      .not.toHaveProperty("allowInterruptReconcile");
    expect(textTurn.context.cognition.interactionCore.constraints)
      .not.toContain("Respect interruptions; do not assume an interrupted reply was fully delivered.");
  });

  it("freezes a detached copy without freezing pipeline-owned context", () => {
    const sourceMood = { valence: 0.2 };
    const textTurn = createCanonicalTextTurnSnapshot({
      turnId: "text-context-002",
      personalityId: 42,
      userId: 7,
      affect: { mood: sourceMood },
    });

    expect(Object.isFrozen(textTurn.context.affect.mood)).toBe(true);
    expect(Object.isFrozen(sourceMood)).toBe(false);
    sourceMood.valence = 0.7;
    expect(textTurn.context.affect.mood.valence).toBe(0.2);
  });
});