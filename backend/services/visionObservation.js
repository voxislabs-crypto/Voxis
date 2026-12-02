import { randomUUID } from "node:crypto";

export const VISION_EPISTEMIC_STATUSES = Object.freeze([
  "observed",
  "inferred",
  "unknown",
]);

const statusSchema = { type: "string", enum: VISION_EPISTEMIC_STATUSES };
const confidenceSchema = { type: "number", minimum: 0, maximum: 1 };
const nullableEntityIdSchema = { type: ["string", "null"] };

export const VISION_OBSERVATION_SCHEMA = Object.freeze({
  type: "object",
  required: [
    "observationId",
    "mediaId",
    "timestamp",
    "sourceType",
    "sceneSummary",
    "entities",
    "actions",
    "states",
    "relations",
    "changeType",
    "relevance",
    "links",
    "provenance",
  ],
  properties: {
    observationId: { type: "string" },
    mediaId: nullableEntityIdSchema,
    timestamp: { type: "string", format: "date-time" },
    sourceType: { const: "vision" },
    sceneSummary: { type: "string" },
    entities: {
      type: "array",
      items: {
        type: "object",
        required: ["entityId", "type", "label", "attributes", "confidence"],
        properties: {
          entityId: { type: "string" },
          type: { type: "string", enum: ["person", "object", "animal", "other"] },
          label: { type: "string" },
          attributes: {
            type: "array",
            items: {
              type: "object",
              required: ["key", "value", "status", "confidence"],
              properties: {
                key: { type: "string" },
                value: { type: "string" },
                status: statusSchema,
                confidence: confidenceSchema,
              },
            },
          },
          confidence: confidenceSchema,
        },
      },
    },
    actions: {
      type: "array",
      items: {
        type: "object",
        required: ["actorEntityId", "action", "targetEntityId", "status", "confidence"],
        properties: {
          actorEntityId: nullableEntityIdSchema,
          action: { type: "string" },
          targetEntityId: nullableEntityIdSchema,
          status: statusSchema,
          confidence: confidenceSchema,
        },
      },
    },
    states: {
      type: "array",
      items: {
        type: "object",
        required: ["subjectEntityId", "state", "value", "status", "confidence"],
        properties: {
          subjectEntityId: nullableEntityIdSchema,
          state: { type: "string" },
          value: { type: "string" },
          status: statusSchema,
          confidence: confidenceSchema,
        },
      },
    },
    relations: {
      type: "array",
      items: {
        type: "object",
        required: ["subjectEntityId", "relation", "objectEntityId", "status", "confidence"],
        properties: {
          subjectEntityId: nullableEntityIdSchema,
          relation: { type: "string" },
          objectEntityId: nullableEntityIdSchema,
          status: statusSchema,
          confidence: confidenceSchema,
        },
      },
    },
    changeType: { type: "string" },
    relevance: {
      type: "object",
      required: ["score", "reason", "matchedOpenLoops", "matchedMemoryIds"],
      properties: {
        score: { type: "number", minimum: 0, maximum: 1 },
        reason: { type: ["string", "null"] },
        matchedOpenLoops: { type: "array", items: { type: "string" } },
        matchedMemoryIds: { type: "array", items: { type: "string" } },
      },
    },
    links: { type: "array", items: { type: "object" } },
    provenance: { type: "object" },
    embedding: { type: "array", items: { type: "number" } },
  },
  additionalProperties: false,
});

export const VISION_PERCEPTION_SCHEMA = [
  "{",
  '  "sceneSummary": "string",',
  '  "entities": [{',
  '    "entityId": "ent_1",',
  '    "type": "person" | "object" | "animal" | "other",',
  '    "label": "string",',
  '    "attributes": [{ "key": "string", "value": "string", "status": "observed" | "inferred" | "unknown", "confidence": 0.0 }],',
  '    "confidence": 0.0',
  "  }],",
  '  "actions": [{ "actorEntityId": "ent_1", "action": "string", "targetEntityId": null, "status": "observed" | "inferred" | "unknown", "confidence": 0.0 }],',
  '  "states": [{ "subjectEntityId": null, "state": "string", "value": "string", "status": "observed" | "inferred" | "unknown", "confidence": 0.0 }],',
  '  "relations": [{ "subjectEntityId": "ent_1", "relation": "string", "objectEntityId": "ent_2", "status": "observed" | "inferred" | "unknown", "confidence": 0.0 }],',
  '  "changeType": "new"',
  "}",
].join("\n");

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOnlyKeys(value, allowed) {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function validConfidence(value) {
  return Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 1;
}

function validStatus(value) {
  return VISION_EPISTEMIC_STATUSES.includes(value);
}

export function validateVisionPerception(value) {
  const keys = ["sceneSummary", "entities", "actions", "states", "relations", "changeType"];
  if (!isObject(value) || Object.keys(value).some((key) => !keys.includes(key))) return null;
  if (
    typeof value.sceneSummary !== "string"
    || !value.sceneSummary.trim()
    || value.sceneSummary.length > 3000
    || !["entities", "actions", "states", "relations"].every((key) => Array.isArray(value[key]))
    || !keys.every((key) => Object.hasOwn(value, key))
    || typeof value.changeType !== "string"
  ) return null;

  if (value.entities.length > 16 || value.actions.length > 24 || value.states.length > 24 || value.relations.length > 24) {
    return null;
  }
  for (const entity of value.entities) {
    if (
      !isObject(entity)
      || !hasOnlyKeys(entity, ["entityId", "type", "label", "attributes", "confidence"])
      || typeof entity.entityId !== "string"
      || !["person", "object", "animal", "other"].includes(entity.type)
      || typeof entity.label !== "string"
      || !entity.label.trim()
      || !Array.isArray(entity.attributes)
      || !validConfidence(entity.confidence)
    ) return null;
    for (const attribute of entity.attributes) {
      if (
        !isObject(attribute)
        || !hasOnlyKeys(attribute, ["key", "value", "status", "confidence"])
        || typeof attribute.key !== "string"
        || !attribute.key.trim()
        || typeof attribute.value !== "string"
        || !attribute.value.trim()
        || !validStatus(attribute.status)
        || !validConfidence(attribute.confidence)
      ) return null;
    }
  }

  for (const action of value.actions) {
    if (
      !isObject(action)
      || !hasOnlyKeys(action, ["actorEntityId", "action", "targetEntityId", "status", "confidence"])
      || typeof action.action !== "string"
      || !action.action.trim()
      || !(action.actorEntityId === null || typeof action.actorEntityId === "string")
      || !(action.targetEntityId === null || typeof action.targetEntityId === "string")
      || !validStatus(action.status)
      || !validConfidence(action.confidence)
    ) return null;
  }
  for (const state of value.states) {
    if (
      !isObject(state)
      || !hasOnlyKeys(state, ["subjectEntityId", "state", "value", "status", "confidence"])
      || typeof state.state !== "string"
      || !state.state.trim()
      || typeof state.value !== "string"
      || !state.value.trim()
      || !(state.subjectEntityId === null || typeof state.subjectEntityId === "string")
      || !validStatus(state.status)
      || !validConfidence(state.confidence)
    ) return null;
  }
  for (const relation of value.relations) {
    if (
      !isObject(relation)
      || !hasOnlyKeys(relation, ["subjectEntityId", "relation", "objectEntityId", "status", "confidence"])
      || typeof relation.relation !== "string"
      || !relation.relation.trim()
      || !(relation.subjectEntityId === null || typeof relation.subjectEntityId === "string")
      || !(relation.objectEntityId === null || typeof relation.objectEntityId === "string")
      || !validStatus(relation.status)
      || !validConfidence(relation.confidence)
    ) return null;
  }
  return value;
}

export function createVisionObservation(perception, {
  observationId = randomUUID(),
  mediaId = null,
  timestamp = new Date().toISOString(),
  model = "unknown",
  provenance = {},
} = {}) {
  const validated = validateVisionPerception(perception);
  if (!validated) {
    throw new Error("Vision perception does not match the canonical observation schema.");
  }
  return {
    observationId,
    mediaId: mediaId == null ? null : String(mediaId),
    timestamp,
    sourceType: "vision",
    sceneSummary: validated.sceneSummary.trim(),
    entities: validated.entities,
    actions: validated.actions,
    states: validated.states,
    relations: validated.relations,
    changeType: validated.changeType,
    relevance: {
      score: 0,
      reason: null,
      matchedOpenLoops: [],
      matchedMemoryIds: [],
    },
    links: [],
    provenance: {
      ...provenance,
      model: String(model || "unknown").slice(0, 120),
      generatedAt: timestamp,
    },
  };
}

export function mapLegacyVisualObservation(row = {}) {
  const content = String(row.content || row.modelDraft || "").replace(/\s+/g, " ").trim();
  if (!content) return null;
  const isApproved = row.recordKind !== "event";
  const observed = isApproved
    ? content
    : content.match(/Observed:\s*(.*?)(?:\s+Inference:|$)/i)?.[1]?.trim() || content;
  const inferred = isApproved
    ? ""
    : content.match(/Inference:\s*(.*)$/i)?.[1]?.trim() || "";
  const legacyType = String(row.subjectType || "").toLowerCase();
  const type = ["person", "object", "animal"].includes(legacyType) ? legacyType : "other";
  const confidence = validConfidence(row.confidence) ? Number(row.confidence) : 0.5;
  const timestamp = row.observedAt || row.approvedAt || row.createdAt || new Date().toISOString();
  const attributes = [{
    key: "description",
    value: observed,
    status: "observed",
    confidence,
  }];
  if (inferred) {
    attributes.push({
      key: "possible interpretation",
      value: inferred,
      status: "inferred",
      confidence,
    });
  }
  return {
    observationId: `legacy-visual-${row.id ?? "unknown"}`,
    mediaId: null,
    timestamp,
    sourceType: "vision",
    sceneSummary: observed,
    entities: [{ entityId: "legacy_entity_1", type, label: observed, attributes, confidence }],
    actions: [],
    states: [],
    relations: [],
    changeType: "new",
    relevance: { score: 0, reason: null, matchedOpenLoops: [], matchedMemoryIds: [] },
    links: [],
    provenance: {
      model: String(row.sourceModel || "legacy-visual-memory").slice(0, 120),
      generatedAt: timestamp,
      legacyVisualObservationId: row.id ?? null,
      legacyRecordKind: isApproved ? "approved_note" : "automatic_event",
      userConfirmed: isApproved,
    },
  };
}
