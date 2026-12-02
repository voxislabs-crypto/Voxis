import { describe, expect, it } from "vitest";
import {
  createVisionObservation,
  mapLegacyVisualObservation,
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
