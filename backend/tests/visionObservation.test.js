import { describe, expect, it } from "vitest";
import {
  createVisionObservation,
  inspectVisionPerceptionReply,
  mapLegacyVisualObservation,
  parseVisionPerceptionReply,
  VISION_OBSERVATION_SCHEMA,
  validateVisionPerception,
} from "../services/visionObservation.js";

const perception = {
  sceneSummary: "A mug sits beside a keyboard.",
  entities: [{
    entityId: "ent_1",
    type: "object",
    label: "mug",
    attributes: [{
      key: "color",
      value: "blue",
      status: "inferred",
      confidence: 0.7,
    }],
    confidence: 0.9,
  }],
  actions: [],
  states: [],
  relations: [],
  changeType: "new",
};

describe("parseVisionPerceptionReply / inspectVisionPerceptionReply", () => {
  const json = JSON.stringify(perception, null, 2);

  it("accepts a clean JSON object", () => {
    const inspection = inspectVisionPerceptionReply(json);
    expect(inspection.reason).toBe("ok");
    expect(inspection.perception).toEqual(perception);
    expect(parseVisionPerceptionReply(json)).toEqual(perception);
  });

  it("strips ```json and ``` markdown code fences around valid JSON", () => {
    const fenced = `\`\`\`json\n${json}\n\`\`\``;
    expect(inspectVisionPerceptionReply(fenced).reason).toBe("ok");
    expect(parseVisionPerceptionReply(fenced)).toEqual(perception);
    expect(parseVisionPerceptionReply(`\`\`\`\n${json}\n\`\`\``)).toEqual(perception);
    expect(parseVisionPerceptionReply(`Sure! Here you go:\n\`\`\`json\n${json}\n\`\`\`\nDone.`)).toEqual(perception);
  });

  it("tolerates prose around a raw JSON object", () => {
    expect(parseVisionPerceptionReply(`Here is the observation:\n${json}\nHope that helps.`)).toEqual(perception);
  });

  it("classifies empty output", () => {
    expect(inspectVisionPerceptionReply("").reason).toBe("empty");
    expect(inspectVisionPerceptionReply("   \n ").reason).toBe("empty");
    expect(inspectVisionPerceptionReply("```json\n```").reason).toBe("non_json");
  });

  it("classifies non-JSON output", () => {
    expect(inspectVisionPerceptionReply("I cannot analyze this image.").reason).toBe("non_json");
    expect(inspectVisionPerceptionReply("[1, 2, 3]").reason).toBe("non_json");
    expect(inspectVisionPerceptionReply("no braces at all").reason).toBe("non_json");
  });

  it("classifies malformed or truncated JSON", () => {
    const truncated = `\`\`\`json\n${json.slice(0, json.length - 20)}`;
    expect(inspectVisionPerceptionReply(truncated).reason).toBe("malformed_json");
    expect(inspectVisionPerceptionReply("{ not json }").reason).toBe("malformed_json");
    expect(inspectVisionPerceptionReply(truncated).detail).toBeTruthy();
  });

  it("classifies valid JSON that does not match the observation schema", () => {
    expect(inspectVisionPerceptionReply(JSON.stringify({ ...perception, extra: true })).reason).toBe("schema_mismatch");
    expect(inspectVisionPerceptionReply(JSON.stringify({ ...perception, relevance: { score: 1 } })).reason).toBe("schema_mismatch");
    expect(inspectVisionPerceptionReply(JSON.stringify({ sceneSummary: "x" })).reason).toBe("schema_mismatch");
    expect(inspectVisionPerceptionReply(JSON.stringify({
      ...perception,
      sceneSummary: "",
    })).reason).toBe("schema_mismatch");
    expect(inspectVisionPerceptionReply(JSON.stringify({
      ...perception,
      entities: [{ ...perception.entities[0], confidence: 2 }],
    })).reason).toBe("schema_mismatch");
    expect(inspectVisionPerceptionReply(JSON.stringify({
      ...perception,
      entities: [{ ...perception.entities[0], attributes: [{ ...perception.entities[0].attributes[0], status: "user_confirmed" }] }],
    })).reason).toBe("schema_mismatch");
  });

  it("rejects extra keys inside nested perception objects", () => {
    expect(parseVisionPerceptionReply(JSON.stringify({
      ...perception,
      entities: [{ ...perception.entities[0], extra: 1 }],
    }))).toBeNull();
    expect(parseVisionPerceptionReply(JSON.stringify({
      ...perception,
      actions: [{ actorEntityId: null, action: "x", targetEntityId: null, status: "observed", confidence: 0.5, extra: 1 }],
    }))).toBeNull();
  });
});

describe("canonical vision observation", () => {
  it("defines one versionless schema with application-owned relevance fields", () => {
    expect(VISION_OBSERVATION_SCHEMA.required).toContain("relevance");
    expect(VISION_OBSERVATION_SCHEMA.required).toContain("provenance");
    expect(VISION_OBSERVATION_SCHEMA.properties.sourceType).toEqual({ const: "vision" });
    expect(VISION_OBSERVATION_SCHEMA.properties.entities.items.properties.attributes.items.properties.status.enum)
      .toEqual(["observed", "inferred", "unknown"]);
    expect(VISION_OBSERVATION_SCHEMA.properties.embedding).toBeDefined();
  });

  it("adds application-owned fields to perception and initializes relevance and links", () => {
    const observation = createVisionObservation(perception, {
      observationId: "obs-1",
      mediaId: "media-1",
      timestamp: "2026-12-02T00:00:00.000Z",
      model: "vision-model",
    });

    expect(observation).toMatchObject({
      observationId: "obs-1",
      mediaId: "media-1",
      timestamp: "2026-12-02T00:00:00.000Z",
      sourceType: "vision",
      relevance: { score: 0, matchedOpenLoops: [], matchedMemoryIds: [] },
      links: [],
      provenance: { model: "vision-model" },
    });
    expect(observation.entities[0].attributes[0].status).toBe("inferred");
    expect(Object.hasOwn(observation, "metadata")).toBe(false);
  });

  it("rejects untrusted or invalid epistemic statuses and application fields", () => {
    expect(validateVisionPerception({
      ...perception,
      relevance: { score: 1 },
    })).toBeNull();
    expect(validateVisionPerception({
      ...perception,
      entities: [{
        ...perception.entities[0],
        attributes: [{
          ...perception.entities[0].attributes[0],
          status: "user_confirmed",
        }],
      }],
    })).toBeNull();
  });

  it("maps legacy events and approved notes into the same observation shape", () => {
    const event = mapLegacyVisualObservation({
      id: 12,
      content: "Observed: A blue mug is on the desk. Inference: It may be used for coffee.",
      recordKind: "event",
      confidence: 0.8,
      subjectType: "object",
      createdAt: "2026-12-01T00:00:00.000Z",
    });
    const approved = mapLegacyVisualObservation({
      id: 13,
      content: "A blue mug is my favorite.",
      recordKind: "approved",
      createdAt: "2026-12-01T00:00:00.000Z",
    });

    expect(event).toMatchObject({
      sourceType: "vision",
      entities: [{ attributes: [
        { status: "observed" },
        { status: "inferred" },
      ] }],
      provenance: { legacyRecordKind: "automatic_event", userConfirmed: false },
    });
    expect(approved).toMatchObject({
      sourceType: "vision",
      provenance: { legacyRecordKind: "approved_note", userConfirmed: true },
    });
  });
});
