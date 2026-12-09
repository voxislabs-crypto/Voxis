import {
  getRelevantVisualObservations,
} from "../models/visualMemoryModel.js";
import {
  listWorkingVisionObservations,
  listExpiredVisionObservationRecords,
  listExpiredVisionMedia,
  deleteVisionObservationRecord,
  createVisionMedia,
  createVisionObservationRecord,
  deleteVisionMediaRecord,
  setVisionObservationRelevance,
} from "../models/visionObservationModel.js";
import {
  generateChatCompletionWithMeta,
  generateEmbedding,
  getEmbeddingModelName,
  isEmbeddingConfigured,
} from "./llmService.js";
import { createVisionMemoryCandidate } from "../models/memoryModel.js";
import { stageMemoryCandidate } from "./memoryCandidateService.js";
import {
  buildVisionPerceptionUserPrompt,
  buildVisionUserContent,
  validateVisionFrames,
  VISION_PERCEPTION_SYSTEM_PROMPT,
} from "./visionInputService.js";
import { createVisionObservation, inspectVisionPerceptionReply, mapLegacyVisualObservation, validateVisionPerception } from "./visionObservation.js";
import { localVisionMediaStore } from "./visionMediaStore.js";

const WORKING_VISION_RELEVANCE_THRESHOLD = 0.3;
const TARGETED_VISION_QUESTION_THRESHOLD = WORKING_VISION_RELEVANCE_THRESHOLD;
const RELEVANCE_STOP_WORDS = new Set([
  "about", "after", "also", "and", "are", "but", "for", "from", "have", "into",
  "its", "like", "that", "the", "their", "this", "was", "what", "when", "where",
  "which", "with", "you", "your",
]);

function boundedConfigNumber(value, fallback, min, max) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

export function getVisionMemoryCandidateConfig(
  overrides = {},
  injectionThreshold = WORKING_VISION_RELEVANCE_THRESHOLD,
) {
  const enabledValue = String(process.env.VOXIS_VISION_MEMORY_CANDIDATES ?? "true")
    .trim()
    .toLowerCase();
  return {
    enabled: !["0", "false", "off", "no"].includes(enabledValue),
    relevanceThreshold: boundedConfigNumber(
      process.env.VOXIS_VISION_CANDIDATE_RELEVANCE_THRESHOLD,
      injectionThreshold,
      0,
      1,
    ),
    minimumEntityCount: Math.round(boundedConfigNumber(
      process.env.VOXIS_VISION_CANDIDATE_MIN_ENTITY_COUNT,
      1,
      1,
      8,
    )),
    minimumEntityConfidence: boundedConfigNumber(
      process.env.VOXIS_VISION_CANDIDATE_MIN_CONFIDENCE,
      0.75,
      0,
      1,
    ),
    ...overrides,
  };
}

function fail(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  throw error;
}

// Generation budget for the structured observation. The Pro perception schema
// can produce long JSON; a small budget truncates it mid-object. Retry once with
// a larger budget and a stricter instruction when the first reply does not parse.
const VISION_OBSERVATION_MAX_TOKENS = 2000;
const VISION_OBSERVATION_RETRY_MAX_TOKENS = 2400;

const VISION_REPAIR_PROMPT = [
  "Your previous reply was not a valid structured observation matching the required schema.",
  "Reply again with exactly one complete, compact JSON object and nothing else.",
  "No markdown, no code fences, no commentary, no extra keys.",
  "Use exactly these keys: sceneSummary, entities, actions, states, relations, changeType.",
  "Do not truncate; close every string, array, and object. The output must parse as valid JSON.",
].join("\n");

function logVisionParseFailure(stage, inspection, { model, rawReply, attempt }) {
  // Keep the raw model response visible for debugging. The raw response is also
  // attached to the thrown error when both attempts fail.
  console.warn("[vision] structured observation parse failed", {
    stage,
    attempt,
    reason: inspection.reason,
    detail: inspection.detail ?? null,
    model: model || null,
    rawReplyLength: String(rawReply || "").length,
    rawReply: String(rawReply || ""),
  });
}

function visionParseFailureMessage(reason, detail) {
  switch (reason) {
    case "malformed_json":
      return `The selected model returned invalid vision observation JSON${detail ? `: ${detail}` : "."}`;
    case "schema_mismatch":
      return "The selected model returned perception outside the required schema.";
    case "empty":
    case "non_json":
    default:
      return "The selected model did not return a structured vision observation.";
  }
}

export async function draftStructuredVisionObservation(frame, {
  generate = generateChatCompletionWithMeta,
} = {}) {
  const validation = validateVisionFrames([frame]);
  if (validation.error) fail(validation.error);

  const baseMessages = [
    { role: "system", content: VISION_PERCEPTION_SYSTEM_PROMPT },
    {
      role: "user",
      content: buildVisionUserContent(
        buildVisionPerceptionUserPrompt(),
        validation.frames,
      ),
    },
  ];

  const runGenerate = (messages, maxTokens) => generate(messages, {
    temperature: 0.1,
    maxTokens,
    allowModelFallback: false,
  });

  let result = await runGenerate(baseMessages, VISION_OBSERVATION_MAX_TOKENS);
  let rawReply = String(result?.reply || "").trim();
  let model = String(result?.model || "").trim();
  let inspection = inspectVisionPerceptionReply(rawReply);

  if (!inspection.perception) {
    logVisionParseFailure("first", inspection, { model, rawReply, attempt: 1 });

    // Parse-and-retry: show the model its own reply, tighten the instruction,
    // and give it a larger token budget. Only then fail with the raw response.
    const retryMessages = [
      ...baseMessages,
      { role: "assistant", content: rawReply || "(empty response)" },
      { role: "user", content: VISION_REPAIR_PROMPT },
    ];
    const retry = await runGenerate(retryMessages, VISION_OBSERVATION_RETRY_MAX_TOKENS);
    const retryRawReply = String(retry?.reply || "").trim();
    const retryModel = String(retry?.model || "").trim() || model;
    const retryInspection = inspectVisionPerceptionReply(retryRawReply);

    if (retryInspection.perception) {
      result = retry;
      rawReply = retryRawReply;
      model = retryModel;
      inspection = retryInspection;
    } else {
      logVisionParseFailure("retry", retryInspection, { model: retryModel, rawReply: retryRawReply, attempt: 2 });
      const error = new Error(visionParseFailureMessage(retryInspection.reason, retryInspection.detail));
      error.statusCode = 502;
      error.rawResponse = retryRawReply;
      error.rawFirstResponse = rawReply;
      error.reason = retryInspection.reason;
      error.model = retryModel || null;
      error.attempts = 2;
      throw error;
    }
  }

  const perception = inspection.perception;
  const sourceModel = model.trim().slice(0, 120);
  return {
    observation: createVisionObservation(perception, {
      model: sourceModel || result?.model,
    }),
    perception,
    sourceModel,
  };
}

export async function cleanupExpiredVisionAssets({
  now = Date.now(),
  limit = 100,
  mediaStore = localVisionMediaStore,
} = {}) {
  let observationsDeleted = 0;
  for (const observation of listExpiredVisionObservationRecords(now, limit)) {
    if (deleteVisionObservationRecord(observation.id, observation.userId, observation.personalityId)) {
      observationsDeleted += 1;
    }
  }

  let mediaDeleted = 0;
  let mediaDeleteFailures = 0;
  for (const media of listExpiredVisionMedia(now, limit)) {
    try {
      await mediaStore.delete(media.relativePath);
      if (deleteVisionMediaRecord(media.id, media.userId, media.personalityId)) {
        mediaDeleted += 1;
      }
    } catch (error) {
      mediaDeleteFailures += 1;
      console.warn("[vision] expired media cleanup failed", {
        mediaId: media.id,
        error: String(error?.message || error || "unknown"),
      });
    }
  }

  return { observationsDeleted, mediaDeleted, mediaDeleteFailures };
}

export async function captureStructuredVisionObservations({
  frames,
  userId,
  personalityId,
  generate,
  mediaStore = localVisionMediaStore,
}) {
  if (!Array.isArray(frames) || frames.length === 0) return [];
  try {
    await cleanupExpiredVisionAssets({ mediaStore });
  } catch (error) {
    console.warn("[vision] expired asset cleanup could not complete", {
      error: String(error?.message || error || "unknown"),
    });
  }
  const observations = [];
  for (const frame of frames) {
    const dataUrl = typeof frame === "string" ? frame : frame?.dataUrl;
    const stored = await mediaStore.save(dataUrl);
    let media = null;
    try {
      media = createVisionMedia({
        userId,
        personalityId,
        ...stored,
        relativePath: stored.storageKey || stored.relativePath,
      });
      const drafted = await draftStructuredVisionObservation(frame, { generate });
      const observation = createVisionObservation(drafted.perception, {
        mediaId: media.id,
        model: drafted.sourceModel,
      });
      const persisted = createVisionObservationRecord({
        userId,
        personalityId,
        mediaId: media.id,
        observation,
      });
      observations.push(persisted);
    } catch (error) {
      const removed = media
        ? deleteVisionMediaRecord(media.id, userId, personalityId)
        : null;
      if (removed) await mediaStore.delete(removed.relativePath);
      else await mediaStore.delete(stored.storageKey || stored.relativePath);
      throw error;
    }
  }
  return observations;
}

export async function captureAutomaticVisualEvent({
  frame,
  userId,
  personalityId,
  generate,
}) {
  const [observation] = await captureStructuredVisionObservations({
    frames: [frame],
    userId,
    personalityId,
    generate,
  });
  return observation || null;
}

export function saveApprovedVisualObservation({
  userId,
  personalityId,
  modelDraft,
  content,
  sourceModel = "",
}) {
  const approvedContent = String(content || "").replace(/\s+/g, " ").trim();
  const draft = String(modelDraft || "").replace(/\s+/g, " ").trim();
  if (!approvedContent || approvedContent.length > 500 || !draft || draft.length > 500) {
    throw new Error("Approved visual observations must contain valid draft and content text.");
  }
  const model = String(sourceModel || "").trim().slice(0, 120);
  const observation = createVisionObservation({
    sceneSummary: approvedContent,
    entities: [{
      entityId: "approved_entity_1",
      type: "other",
      label: approvedContent,
      attributes: [{
        key: "user-approved description",
        value: approvedContent,
        status: "observed",
        confidence: 1,
      }],
      confidence: 1,
    }],
    actions: [],
    states: [],
    relations: [],
    changeType: "new",
  }, {
    model: model || "user-approved",
    provenance: {
      userConfirmed: true,
      modelDraft: draft,
      sourceModel: model,
    },
  });
  return createVisionObservationRecord({
    userId,
    personalityId,
    observation,
    expiresAt: null,
  });
}

export async function retrieveVisualObservations(userId, personalityId, query, limit = 3) {
  let queryEmbedding = null;
  if (isEmbeddingConfigured()) {
    try {
      queryEmbedding = await generateEmbedding(query);
    } catch (error) {
      console.warn("[Visual memory] query embedding failed; using lexical retrieval", {
        error: String(error?.message || error || "unknown"),
      });
    }
  }
  return getRelevantVisualObservations(userId, personalityId, query, limit, queryEmbedding);
}

function relevanceTokens(value) {
  const text = Array.isArray(value) ? value.join(" ") : String(value || "");
  return new Set(
    (text.toLowerCase().match(/[a-z0-9]{3,}/g) || [])
      .filter((token) => !RELEVANCE_STOP_WORDS.has(token)),
  );
}

function visionRecordText(record) {
  return [
    record.sceneSummary,
    ...(Array.isArray(record.entities) ? record.entities.flatMap((entity) => [
      entity.label,
      ...(Array.isArray(entity.attributes)
        ? entity.attributes.flatMap((attribute) => [attribute.key, attribute.value])
        : []),
    ]) : []),
    ...(Array.isArray(record.actions) ? record.actions.map((action) => action.action) : []),
    ...(Array.isArray(record.states) ? record.states.flatMap((state) => [state.state, state.value]) : []),
  ].filter(Boolean).join(" ");
}

function overlapScore(queryTokens, observationTokens) {
  if (!queryTokens.size || !observationTokens.size) return 0;
  let matches = 0;
  for (const token of queryTokens) {
    if (observationTokens.has(token)) matches += 1;
  }
  return matches / Math.min(queryTokens.size, observationTokens.size);
}

export function scoreVisionObservationRelevance(record, {
  currentTopics = "",
  openLoopHints = "",
  goals = [],
  memoryFacts = [],
} = {}) {
  const observationTokens = relevanceTokens(visionRecordText(record || {}));
  const cues = [
    { type: "current topic", value: currentTopics },
    { type: "open loop", value: openLoopHints },
    { type: "goal", value: goals },
  ]
    .map((cue) => ({ ...cue, tokens: relevanceTokens(cue.value) }))
    .filter((cue) => cue.tokens.size > 0);
  if (!observationTokens.size || (!cues.length && !memoryFacts.length)) {
    return { score: 0, reason: null, matchedOpenLoops: [], matchedMemoryIds: [] };
  }

  const ranked = cues
    .map((cue) => ({ ...cue, score: overlapScore(cue.tokens, observationTokens) }))
    .sort((left, right) => right.score - left.score);
  const best = ranked[0] || null;
  const matchedMemories = (Array.isArray(memoryFacts) ? memoryFacts : [])
    .map((memory) => ({
      memory,
      score: overlapScore(
        relevanceTokens(memory?.content),
        observationTokens,
      ),
    }))
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, 5);
  const bestScore = Math.max(best?.score || 0, ...matchedMemories.map(({ score }) => score));
  if (bestScore === 0) {
    return { score: 0, reason: null, matchedOpenLoops: [], matchedMemoryIds: [] };
  }
  const openLoopItems = Array.isArray(openLoopHints) ? openLoopHints : [openLoopHints];
  return {
    score: Math.min(1, bestScore),
    reason: `Matched ${best && best.score >= bestScore ? best.type : "memory"} terms: ${[
      ...(best && best.score >= bestScore
        ? [...best.tokens]
        : relevanceTokens(matchedMemories.map(({ memory }) => memory?.content).join(" "))),
    ]
      .filter((token) => observationTokens.has(token))
      .slice(0, 12)
      .join(", ")}`.slice(0, 300),
    matchedOpenLoops: best?.type === "open loop"
      ? openLoopItems
        .map((hint) => String(hint || "").trim())
        .filter((hint) => overlapScore(relevanceTokens(hint), observationTokens) > 0)
        .slice(0, 5)
      : [],
    matchedMemoryIds: matchedMemories.map(({ memory }) => memory?.id)
      .filter((id) => id !== undefined && id !== null)
      .map(String),
  };
}

function qualifiesForVisionMemoryCandidate(record, relevanceScore, config) {
  if (relevanceScore >= config.relevanceThreshold) return true;
  const clearEntities = (Array.isArray(record?.entities) ? record.entities : [])
    .filter((entity) => (
      typeof entity?.label === "string"
      && entity.label.trim()
      && ["person", "object", "animal", "other"].includes(entity.type)
      && Number.isFinite(Number(entity.confidence))
      && Number(entity.confidence) >= 0
      && Number(entity.confidence) <= 1
    ));
  if (clearEntities.length < config.minimumEntityCount) return false;
  const averageConfidence = clearEntities.reduce(
    (sum, entity) => sum + Number(entity.confidence),
    0,
  ) / clearEntities.length;
  return averageConfidence >= config.minimumEntityConfidence;
}

export function retrieveRelevantWorkingVisionObservations(userId, personalityId, {
  currentTopics = "",
  openLoopHints = "",
  goals = [],
  memoryFacts = [],
  limit = 3,
  threshold = WORKING_VISION_RELEVANCE_THRESHOLD,
  candidateConfig = {},
} = {}) {
  const candidateSettings = getVisionMemoryCandidateConfig(candidateConfig, threshold);
  const observations = listWorkingVisionObservations(userId, personalityId);
  return observations
    .map((observation) => {
      const relevance = scoreVisionObservationRelevance(observation.record, {
        currentTopics,
        openLoopHints,
        goals,
        memoryFacts,
      });
      const updated = setVisionObservationRelevance(
        observation.id,
        userId,
        personalityId,
        relevance,
      );
      if (!updated) return null;
      let candidateMemoryId = null;
      if (
        updated.record.provenance?.userConfirmed !== true
        && candidateSettings.enabled
        && qualifiesForVisionMemoryCandidate(
          updated.record,
          relevance.score,
          candidateSettings,
        )
      ) {
        const preparedCandidate = createVisionMemoryCandidate({
          personalityId,
          userId,
          observation: updated.record,
          relevance,
          persist: false,
        });
        const stagedCandidate = stageMemoryCandidate({
          targetType: "personality",
          targetId: personalityId,
          content: preparedCandidate.content,
          memoryType: "vision_observation",
          importance: 5,
          sourceModality: "vision",
          sourceTurnId: null,
          scopeType: "persona_user",
          scopePersonalityId: personalityId,
          scopeUserId: userId,
          sourceOccurredAt: preparedCandidate.sourceOccurredAt,
          extractorName: "visualMemoryService",
          confidence: preparedCandidate.metadata.confidence,
          provenanceClass: "inferred",
          evidenceSummary: String(updated.record.sceneSummary || "").slice(0, 1000),
        });
        if (!stagedCandidate.ok) {
          throw new Error(`Vision memory candidate could not be staged: ${stagedCandidate.reason || "unknown error"}`);
        }
        candidateMemoryId = stagedCandidate.promotedMemoryId;
      }
      return { ...updated, relevance, candidateMemoryId };
    })
    .filter((observation) => observation && observation.relevance.score >= threshold)
    .sort((left, right) => right.relevance.score - left.relevance.score
      || String(right.createdAt || "").localeCompare(String(left.createdAt || "")))
    .slice(0, Math.min(10, Math.max(1, Number.parseInt(limit, 10) || 3)));
}

export function buildVisualMemoryPromptSection(observations = []) {
  if (!Array.isArray(observations) || observations.length === 0) return "";

  const lines = observations
    .slice(0, 3)
    .map((observation) => {
      const canonical = mapLegacyVisualObservation(observation);
      if (!canonical) return "";
      const kind = canonical.provenance.userConfirmed
        ? "legacy user-approved observation"
        : "legacy automatic observation";
      const context = String(observation.context || "").replace(/\s+/g, " ").trim();
      const suffix = context ? ` (context: ${context})` : "";
      const attributes = canonical.entities[0]?.attributes || [];
      const epistemics = attributes.map((attribute) => (
        `${attribute.value} [${attribute.status}]`
      )).join("; ");
      return `- [${kind}] ${canonical.sceneSummary}${epistemics ? ` Evidence: ${epistemics}.` : ""}${suffix}`;
    })
    .filter((line) => line !== "-");
  if (!lines.length) return "";

  return [
    "== PRIVATE VISUAL BACKGROUND (COMPATIBILITY VIEW) ==",
    "These compact notes from shared images are machine-produced, incomplete, or stale. Keep them in the background; do not recite them or use them to diagnose the user's physical or emotional state.",
    ...lines,
    "React in character only when the context naturally matters to the current turn.",
  ].join("\n");
}

function hasClearVisionContent(record) {
  const entities = Array.isArray(record?.entities) ? record.entities : [];
  const actions = Array.isArray(record?.actions) ? record.actions : [];
  const clearEntity = entities.some((entity) => {
    const label = String(entity?.label || "").replace(/\s+/g, " ").trim();
    const confidence = Number(entity?.confidence);
    return label && (Number.isFinite(confidence) ? confidence >= 0.4 : true);
  });
  const clearAction = actions.some((action) => {
    const label = String(action?.label || action?.action || "").replace(/\s+/g, " ").trim();
    const confidence = Number(action?.confidence);
    return label && (Number.isFinite(confidence) ? confidence >= 0.4 : true);
  });
  return clearEntity || clearAction;
}

function hasUsefulVisionUncertainty(record) {
  const uncertaintyText = [
    record?.sceneSummary,
    record?.metadata?.uncertainty,
  ].filter(Boolean).join(" ").toLowerCase();
  if (/\b(unclear|uncertain|ambiguous|possibly|possible|maybe|appears|inferred|unknown)\b/.test(uncertaintyText)) {
    return true;
  }

  const entities = Array.isArray(record?.entities) ? record.entities : [];
  if (entities.some((entity) => {
    const label = String(entity?.label || "").toLowerCase();
    const confidence = Number(entity?.confidence);
    const attributes = Array.isArray(entity?.attributes) ? entity.attributes : [];
    return /^(unknown|unidentified|ambiguous|unclear)$/.test(label)
      || (Number.isFinite(confidence) && confidence < 0.75)
      || attributes.some((attribute) => ["inferred", "uncertain", "ambiguous"]
        .includes(String(attribute?.status || "").toLowerCase()));
  })) {
    return true;
  }

  const actions = Array.isArray(record?.actions) ? record.actions : [];
  return actions.some((action) => {
    const confidence = Number(action?.confidence);
    const status = String(action?.status || "").toLowerCase();
    return (Number.isFinite(confidence) && confidence < 0.75)
      || ["inferred", "uncertain", "ambiguous"].includes(status);
  });
}

export function getTargetedVisionQuestionConfig(overrides = {}) {
  const enabledValue = String(process.env.VOXIS_VISION_QUESTION_ENABLED ?? "true")
    .trim()
    .toLowerCase();
  return {
    enabled: !["0", "false", "off", "no"].includes(enabledValue),
    relevanceThreshold: boundedConfigNumber(
      process.env.VOXIS_VISION_QUESTION_RELEVANCE_THRESHOLD,
      TARGETED_VISION_QUESTION_THRESHOLD,
      0,
      1,
    ),
    ...overrides,
  };
}

export function shouldAskTargetedVisionQuestion(observation, {
  enabled = true,
  threshold = TARGETED_VISION_QUESTION_THRESHOLD,
  turnAsked = false,
} = {}) {
  if (!enabled || turnAsked) return false;
  const score = Number(observation?.relevance?.score);
  if (!Number.isFinite(score) || score < threshold) return false;
  const record = observation?.record;
  return Boolean(record && hasClearVisionContent(record) && hasUsefulVisionUncertainty(record));
}

export function selectTargetedVisionQuestion(observations = [], options = {}) {
  const config = getTargetedVisionQuestionConfig(options);
  if (!Array.isArray(observations) || !config.enabled || observations.length === 0) return null;

  for (const observation of observations.slice(0, 3)) {
    if (!shouldAskTargetedVisionQuestion(observation, {
      enabled: config.enabled,
      threshold: config.relevanceThreshold,
    })) continue;

    const record = observation.record;
    const person = (Array.isArray(record.entities) ? record.entities : [])
      .find((entity) => /^(unknown|unidentified|person|ambiguous)$/i.test(String(entity?.type || "") || "")
        || /^(unknown|unidentified|person|ambiguous)/i.test(String(entity?.label || "")));
    if (person) {
      return "Who is the person in view?";
    }

    const action = (Array.isArray(record.actions) ? record.actions : [])
      .find((item) => String(item?.label || item?.action || "").trim());
    if (action) {
      const label = String(action.label || action.action).replace(/\s+/g, " ").trim().slice(0, 80);
      return `Are you ${label} right now?`;
    }

    const entity = (Array.isArray(record.entities) ? record.entities : [])
      .find((item) => String(item?.label || "").trim());
    if (entity) {
      const label = String(entity.label).replace(/\s+/g, " ").trim().slice(0, 80);
      const article = /^[aeiou]/i.test(label) ? "an" : "a";
      return `Is that ${article} ${label}?`;
    }
  }
  return null;
}

export function buildWorkingVisionPromptSection(observations = [], options = {}) {
  if (!Array.isArray(observations) || observations.length === 0) return "";
  const lines = observations.slice(0, 3).map(({ record }) => {
    if (!record || typeof record !== "object") return "";
    const summary = String(record.sceneSummary || "").replace(/\s+/g, " ").trim().slice(0, 500);
    if (!summary) return "";
    const entities = (Array.isArray(record.entities) ? record.entities : [])
      .slice(0, 5)
      .map((entity) => {
        const label = String(entity?.label || "").replace(/\s+/g, " ").trim().slice(0, 100);
        const type = String(entity?.type || "other").trim();
        return label ? `${label} (${type})` : "";
      })
      .filter(Boolean);
    const suffix = entities.length ? ` Salient entities: ${entities.join(", ")}.` : "";
    return `- ${summary}${suffix}`;
  }).filter(Boolean);
  if (!lines.length) return "";
  const section = [
    "== PRIVATE AMBIENT VISUAL CONTEXT ==",
    "These short-lived machine-generated notes may be incomplete or stale. Keep them in the background, not as facts to report or labels to analyze. Do not tell the user what their body, face, or mood appears to be.",
    ...lines,
    "Let relevant context color a natural in-character reaction without narrating the observation itself.",
  ];

  const targetedQuestion = selectTargetedVisionQuestion(observations, options);
  if (targetedQuestion) {
    section.push(
      "The visual uncertainty is relevant to this turn. You may ask exactly one short question grounded only in what is visible:",
      `Suggested question: ${targetedQuestion}`,
      "Do not ask any other questions in this turn.",
    );
  }
  return section.join("\n");
}
