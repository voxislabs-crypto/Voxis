export const TURN_CHANNELS = Object.freeze(["text", "voice"]);

export const TURN_LIFECYCLE_STATES = Object.freeze([
  "received",
  "validated",
  "accepted",
  "generating",
  "completed",
  "cancelled",
  "failed",
  "aborted",
]);

export const DELIVERY_LIFECYCLE_STATES = Object.freeze([
  "pending",
  "queued",
  "partially_delivered",
  "acknowledged",
  "interrupted",
  "cancelled",
  "failed",
  "completed",
]);

const TURN_TRANSITIONS = Object.freeze({
  received: new Set(["validated", "failed", "aborted"]),
  validated: new Set(["accepted", "failed", "aborted"]),
  accepted: new Set(["generating", "cancelled", "failed", "aborted"]),
  generating: new Set(["completed", "cancelled", "failed", "aborted"]),
  completed: new Set([]),
  cancelled: new Set([]),
  failed: new Set([]),
  aborted: new Set([]),
});

export function isCanonicalTurnState(state) {
  return TURN_LIFECYCLE_STATES.includes(state);
}

export function isDeliveryLifecycleState(state) {
  return DELIVERY_LIFECYCLE_STATES.includes(state);
}

export function transitionDeliveryLifecycle(delivery, nextState) {
  if (!DELIVERY_LIFECYCLE_STATES.includes(nextState)) {
    throw new TypeError(`Unknown delivery lifecycle state: ${nextState}`);
  }
  return Object.freeze({
    ...delivery,
    lifecycle: nextState,
  });
}

const INTERRUPT_CONSTRAINT = "Respect interruptions; do not assume an interrupted reply was fully delivered.";

export function createCanonicalTurnContext({
  policy = null,
  conversation = {},
  affect = {},
  memory = {},
  vision = {},
  temporal = null,
  cognition = {},
  capabilities = {},
} = {}) {
  const interactionCore = cognition.interactionCore || {};
  const interactionPolicy = interactionCore.interactionPolicy || {};
  const sharedInteractionCore = {
    mode: interactionCore.mode || "mixed",
    grounding: interactionCore.grounding || "",
    interactionPolicy: {
      allowVisionQuestion: Boolean(interactionPolicy.allowVisionQuestion),
      personaFrameOverlaysReality: interactionPolicy.personaFrameOverlaysReality !== false,
      userIsAlwaysReal: interactionPolicy.userIsAlwaysReal !== false,
      realityOverlayEnabled: interactionPolicy.realityOverlayEnabled !== false,
      maxCharacterTheatricality: Number(interactionPolicy.maxCharacterTheatricality) || 0,
      preferDirectness: interactionPolicy.preferDirectness !== false,
    },
    constraints: (Array.isArray(interactionCore.constraints) ? interactionCore.constraints : [])
      .filter((constraint) => constraint !== INTERRUPT_CONSTRAINT),
  };

  return deepFreeze(structuredClone({
    policy,
    conversation: {
      history: Array.isArray(conversation.history) ? conversation.history : [],
      currentMessage: String(conversation.currentMessage || ""),
      rawRecallTurns: Array.isArray(conversation.rawRecallTurns) ? conversation.rawRecallTurns : [],
    },
    affect: {
      mood: affect.mood ?? null,
      baseline: affect.baseline ?? null,
      userAffect: affect.userAffect ?? null,
      appraisal: affect.appraisal ?? null,
      appraisalComputedAt: affect.appraisalComputedAt
        || affect.mood?.affectUpdatedAt
        || null,
      carryoverTurnsRemaining: Number(affect.carryoverTurnsRemaining) || 0,
    },
    memory: {
      personaFacts: Array.isArray(memory.personaFacts) ? memory.personaFacts : [],
      userFacts: Array.isArray(memory.userFacts) ? memory.userFacts : [],
    },
    vision: {
      observations: Array.isArray(vision.observations) ? vision.observations : [],
      workingObservations: Array.isArray(vision.workingObservations) ? vision.workingObservations : [],
      targetedQuestion: vision.targetedQuestion || null,
      attachedFrameCount: Math.max(0, Number(vision.attachedFrameCount) || 0),
    },
    temporal,
    cognition: {
      interactionCore: sharedInteractionCore,
      responseStrategy: cognition.responseStrategy ?? null,
    },
    capabilities: {
      visionQuestion: Boolean(capabilities.visionQuestion ?? interactionPolicy.allowVisionQuestion),
    },
  }));
}

export function transitionCanonicalTurn(turn, nextState, timestamps = {}) {
  const current = String(turn?.turn?.lifecycle || "received");
  if (!TURN_LIFECYCLE_STATES.includes(nextState)) {
    throw new TypeError(`Unknown canonical turn state: ${nextState}`);
  }
  if (!TURN_TRANSITIONS[current]?.has(nextState)) {
    throw new Error(`Invalid canonical turn transition: ${current} -> ${nextState}`);
  }
  const now = String(timestamps.now || new Date().toISOString());
  return Object.freeze({
    ...turn,
    turn: Object.freeze({
      ...turn.turn,
      lifecycle: nextState,
      timestamps: Object.freeze({
        ...turn.turn.timestamps,
        ...(timestamps.acceptedAt ? { acceptedAt: timestamps.acceptedAt } : {}),
        ...(timestamps.preparedAt ? { preparedAt: timestamps.preparedAt } : {}),
        ...(timestamps.generatingAt ? { generatingAt: timestamps.generatingAt } : {}),
        ...(timestamps.terminalAt ? { terminalAt: timestamps.terminalAt } : { terminalAt: ["completed", "cancelled", "failed", "aborted"].includes(nextState) ? now : turn.turn.timestamps?.terminalAt || null }),
      }),
    }),
  });
}

export function createCanonicalTurnSnapshot({
  turnId,
  personalityId,
  userId,
  channel,
  acceptedAt,
  preparedAt,
  context,
  channelContext = {},
} = {}) {
  if (typeof turnId !== "string" || !turnId.trim() || turnId.length > 200) {
    throw new TypeError("A canonical turn requires a stable turnId.");
  }
  const personality = Number(personalityId);
  const owner = userId == null ? null : Number(userId);
  if (!Number.isInteger(personality) || personality <= 0) {
    throw new TypeError("A canonical turn requires personalityId.");
  }
  if (owner != null && (!Number.isInteger(owner) || owner <= 0)) {
    throw new TypeError("A canonical turn requires a positive userId or explicit null.");
  }
  if (!TURN_CHANNELS.includes(channel)) {
    throw new TypeError("A canonical turn requires text or voice channel identity.");
  }

  const now = new Date().toISOString();
  return Object.freeze({
    turn: Object.freeze({
      turnId,
      channel,
      lifecycle: "accepted",
      timestamps: Object.freeze({
        createdAt: acceptedAt || now,
        acceptedAt: acceptedAt || now,
        preparedAt: preparedAt || null,
        generatingAt: null,
        terminalAt: null,
      }),
    }),
    identity: Object.freeze({
      personalityId: personality,
      ownerId: owner,
      scopeKey: `${personality}:${owner ?? "anon"}`,
    }),
    context: deepFreeze(structuredClone(context && typeof context === "object" ? context : {})),
    channelContext: deepFreeze(structuredClone(channelContext && typeof channelContext === "object" ? channelContext : {})),
    delivery: Object.freeze({
      lifecycle: "pending",
      acknowledgedIndexes: Object.freeze([]),
    }),
  });
}

export function freezeCanonicalTurnSnapshot(snapshot) {
  return deepFreeze(structuredClone(snapshot));
}

export function deepFreeze(value, seen = new WeakSet()) {
  if (!value || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) deepFreeze(value[key], seen);
  return Object.freeze(value);
}
