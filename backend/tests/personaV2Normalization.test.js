import { describe, expect, it } from "vitest";
import {
  assertValidPersonaV2Envelope,
  loadPersonaV2Contract,
  normalizePersonaV2Envelope,
} from "../services/personaV2Normalization.js";

describe("Persona V2 schema-driven normalization", () => {
  it("loads the canonical v1 contract and creates a defaulted envelope", async () => {
    const contract = await loadPersonaV2Contract();
    const result = normalizePersonaV2Envelope({
      spec: { identity: { name: "  Ada  ", description: "  Analyst  " } },
    }, contract);

    expect(result.ok).toBe(true);
    expect(result.value.schemaVersion).toBe(1);
    expect(result.value.spec.identity.name).toBe("Ada");
    expect(result.value.spec.identity.description).toBe("Analyst");
    expect(result.value.spec.behavior.values).toEqual([]);
    expect(result.value.spec.cognition.bigFiveProfile.openness).toBe(0.5);
    expect(result.value.provenance["identity.name"].origin).toBe("unresolved");
    expect(result.value.provenance["behavior.values"].origin).toBe("system_default");
  });

  it("requires real identity values instead of accepting example-fixture placeholders", async () => {
    const contract = await loadPersonaV2Contract();
    const result = normalizePersonaV2Envelope({ spec: {} }, contract);

    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.path === "spec.identity.name")).toBe(true);
    expect(result.issues.some((issue) => issue.path === "spec.identity.description")).toBe(true);
  });

  it("preserves explicit zero, false, empty arrays, and empty strings", async () => {
    const contract = await loadPersonaV2Contract();
    const result = normalizePersonaV2Envelope({
      spec: {
        identity: { name: "Zero", description: "Fidelity", narrativeMode: false, gender: "" },
        behavior: { traits: [], quirks: [] },
        expression: { expressionStyle: { interruptionRate: 0 } },
        state: { moodSensitivity: 0.1 },
      },
    }, contract);

    expect(result.ok).toBe(true);
    expect(result.value.spec.identity.narrativeMode).toBe(false);
    expect(result.value.spec.identity.gender).toBe("");
    expect(result.value.spec.behavior.traits).toEqual([]);
    expect(result.value.spec.expression.expressionStyle.interruptionRate).toBe(0);
    expect(result.value.spec.state.moodSensitivity).toBe(0.1);
  });

  it("uses the same canonical shape for modification and preserves untouched fields", async () => {
    const contract = await loadPersonaV2Contract();
    const base = normalizePersonaV2Envelope({
      spec: {
        identity: { name: "Joker", description: "Chaotic comic antagonist" },
        behavior: { traits: ["cynical", "chaotic"] },
      },
    }, contract);
    expect(base.ok).toBe(true);

    const revised = normalizePersonaV2Envelope({
      spec: { behavior: { traits: ["cynical", "diabolical", "chaotic"] } },
    }, contract, { baseEnvelope: base.value, operation: "MODIFY_PERSONA" });

    expect(revised.ok).toBe(true);
    expect(revised.operation).toBe("MODIFY_PERSONA");
    expect(revised.value.spec.identity.name).toBe("Joker");
    expect(revised.value.spec.behavior.traits).toEqual(["cynical", "diabolical", "chaotic"]);
    expect(revised.value.spec.behavior.values).toEqual([]);
  });

  it("rejects unknown fields, invalid enums, and out-of-range values without clamping", async () => {
    const contract = await loadPersonaV2Contract();
    const result = normalizePersonaV2Envelope({
      spec: {
        identity: { name: "Invalid", description: "Test", unexpected: true },
        cognition: { bigFiveProfile: { openness: 1.4 } },
        expression: { expressionProfile: { preset: "made_up" } },
      },
    }, contract);

    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.keyword === "additionalProperties")).toBe(true);
    expect(result.issues.some((issue) => issue.keyword === "maximum")).toBe(true);
    expect(result.issues.some((issue) => issue.keyword === "enum")).toBe(true);
  });

  it("enforces response-focus mode semantics", async () => {
    const contract = await loadPersonaV2Contract();
    const invalid = normalizePersonaV2Envelope({
      spec: {
        identity: { name: "Lens", description: "Test" },
        cognition: {
          responseFocusProfile: { mode: "custom", defaultLens: "balanced", lenses: [] },
        },
      },
    }, contract);
    expect(invalid.ok).toBe(false);
    expect(invalid.issues.some((issue) => issue.keyword === "minItems")).toBe(true);
  });

  it("accepts caller-supplied provenance records and trims list entries", async () => {
    const contract = await loadPersonaV2Contract();
    const result = normalizePersonaV2Envelope({
      spec: {
        identity: { name: "Provenance", description: "Test" },
        behavior: { traits: [" cynical ", "", "chaotic "] },
      },
      provenance: {
        "identity.name": { origin: "user_explicit", confidence: 1, evidence: [" user request "] },
      },
    }, contract);

    expect(result.ok).toBe(true);
    expect(result.value.spec.behavior.traits).toEqual(["cynical", "chaotic"]);
    expect(result.value.provenance["identity.name"].origin).toBe("user_explicit");
    expect(result.value.provenance["identity.name"].evidence).toEqual(["user request"]);
  });

  it("rejects an unsupported schema version instead of silently downgrading it", async () => {
    const contract = await loadPersonaV2Contract();
    const result = normalizePersonaV2Envelope({
      schemaVersion: 2,
      spec: { identity: { name: "Future", description: "Version mismatch" } },
    }, contract);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.keyword === "const")).toBe(true);
  });

  it("rejects credentials, local paths, and derived voice artifacts from portable specifications", async () => {
    const contract = await loadPersonaV2Contract();
    const result = normalizePersonaV2Envelope({
      spec: {
        identity: { name: "Portable", description: "Boundary test." },
        voice: {
          profile: {
            apiKey: "never persist",
            piperModelPath: "C:/private/model.onnx",
            selectedVoiceSample: { path: "C:/private/sample.wav" },
          },
        },
      },
    }, contract);

    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.keyword === "nonPortableField")).toBe(true);
    expect(result.issues.some((issue) => issue.path.includes("apiKey"))).toBe(true);
    expect(result.issues.some((issue) => issue.path.includes("piperModelPath"))).toBe(true);
  });

  it("does not reinterpret explicit null schema versions or malformed provenance", async () => {
    const contract = await loadPersonaV2Contract();
    const invalidVersion = normalizePersonaV2Envelope({
      schemaVersion: null,
      spec: { identity: { name: "Null", description: "Version" } },
    }, contract);
    expect(invalidVersion.ok).toBe(false);
    expect(invalidVersion.issues.some((issue) => issue.keyword === "const")).toBe(true);

    const invalidProvenance = normalizePersonaV2Envelope({
      spec: { identity: { name: "Null", description: "Provenance" } },
      provenance: null,
    }, contract);
    expect(invalidProvenance.ok).toBe(false);
    expect(invalidProvenance.issues.some((issue) => issue.path === "provenance" && issue.keyword === "type")).toBe(true);
  });

  it("throws a structured error through the assertion helper", async () => {
    const contract = await loadPersonaV2Contract();
    expect(() => assertValidPersonaV2Envelope({ spec: {} }, contract)).toThrow(
      "failed normalization/validation",
    );
  });
});
