import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const schemaPath = fileURLToPath(
  new URL("../../docs/persona-v2/PERSONA_SPEC_SCHEMA.v1.json", import.meta.url),
);
const examplePath = fileURLToPath(
  new URL("../../docs/persona-v2/PERSONA_SPEC_SCHEMA.v1.example.json", import.meta.url),
);

describe("Persona V2 canonical schema v1", () => {
  it("loads as a strict, versioned JSON Schema document", async () => {
    const schema = JSON.parse(await readFile(schemaPath, "utf8"));
    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(schema.$id).toContain("persona-spec.v1.json");
    expect(schema.type).toBe("object");
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(["schemaVersion", "spec", "provenance"]);
    expect(schema.properties.schemaVersion.const).toBe(1);
  });

  it("uses one shared persona specification shape for create and modify", async () => {
    const schema = JSON.parse(await readFile(schemaPath, "utf8"));
    const spec = schema.$defs.PersonaSpec;
    expect(spec.required).toEqual([
      "identity", "behavior", "cognition", "expression", "state", "voice",
    ]);
    expect(spec.additionalProperties).toBe(false);
    expect(spec.properties.identity.required).toContain("name");
    expect(spec.properties.behavior.required).toContain("values");
    expect(spec.properties.cognition.properties.responseFocusProfile.$ref)
      .toBe("#/$defs/ResponseFocusProfile");
  });

  it("keeps mutable state, secrets, generated prompts, and derived voice artifacts outside authored spec", async () => {
    const schema = JSON.parse(await readFile(schemaPath, "utf8"));
    const specText = JSON.stringify(schema.$defs.PersonaSpec);
    for (const excluded of [
      "moodState", "emotionDrift", "llmConfig", "apiKey", "systemPrompt",
      "cloneReferenceClipPath", "voiceSampleAnalysis", "prosodyTemplatePath",
      "piperModelPath", "selectedVoiceSample", "voiceTags",
    ]) {
      expect(specText).not.toContain(excluded);
    }
  });

  it("defines explicit response-focus modes and field provenance", async () => {
    const schema = JSON.parse(await readFile(schemaPath, "utf8"));
    expect(schema.$defs.ResponseFocusProfile.properties.mode.enum)
      .toEqual(["auto", "custom", "disabled"]);
    expect(schema.$defs.ProvenanceRecord.properties.origin.enum).toEqual([
      "user_explicit", "inferred", "system_default", "imported", "unresolved",
    ]);
  });

  it("ships a complete normalized example with per-field provenance", async () => {
    const example = JSON.parse(await readFile(examplePath, "utf8"));
    expect(example.schemaVersion).toBe(1);
    expect(example.spec.identity.name).toBeTruthy();
    expect(example.spec.behavior).toHaveProperty("values");
    expect(example.spec.cognition.responseFocusProfile.mode).toBe("auto");
    expect(Object.keys(example.provenance).length).toBeGreaterThan(20);
  });

  it("keeps provider engine availability separate from persisted voice selection", async () => {
    const schema = JSON.parse(await readFile(schemaPath, "utf8"));
    expect(schema.$defs.VoiceProfile.properties.engine.type).toBe("string");
    expect(schema.$defs.VoiceProfile.description).toContain("evaluated separately");
  });
});
