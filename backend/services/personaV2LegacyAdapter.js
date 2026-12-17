import { normalizePersonaV2Envelope } from "./personaV2Normalization.js";

const PORTABLE_VOICE_FIELDS = new Set([
  "enabled",
  "autoplay",
  "realismEnabled",
  "engine",
  "pitch",
  "rate",
  "stability",
  "similarityBoost",
  "style",
  "sfxVolume",
  "preferredVoice",
  "providerVoice",
  "providerModel",
  "piperSpeaker",
  "kokoroVoice",
  "elevenLabsVoiceId",
  "elevenLabsModel",
  "cartesiaVoiceId",
  "cartesiaModel",
  "fishReferenceId",
  "fishModel",
  "voiceSourceType",
  "selectedSampleIndex",
  "selectedVoiceLabel",
  "selectedVoiceConfidence",
]);

function objectOrEmpty(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function listOrEmpty(value) {
  return Array.isArray(value) ? value : [];
}

function portableVoiceProfile(value) {
  const source = objectOrEmpty(value);
  return Object.fromEntries(
    Object.entries(source).filter(([key, item]) =>
      PORTABLE_VOICE_FIELDS.has(key) && item !== undefined,
    ),
  );
}

function legacyProvenance(example) {
  return Object.fromEntries(
    Object.keys(example.provenance || {}).map((fieldId) => [
      fieldId,
      {
        origin: "imported",
        confidence: null,
        evidence: [],
        note: "Imported from a legacy persona record; original field-level authorship provenance is unavailable.",
      },
    ]),
  );
}

/**
 * Maps an owner-authorized legacy persona model into the portable PersonaSpec v1.
 * Runtime state, provider credentials, generated prompts, clone paths, and
 * derived prosody/sample artifacts are intentionally not copied.
 */
export function buildPersonaV2EnvelopeFromLegacy(personality, contract) {
  if (!personality || typeof personality !== "object" || !Number.isInteger(Number(personality.id))) {
    throw new TypeError("An owner-authorized legacy persona record is required.");
  }

  const focus = objectOrEmpty(personality.responseFocusProfile);
  const lenses = listOrEmpty(focus.lenses);
  const spec = {
    identity: {
      name: String(personality.name ?? ""),
      description: String(personality.description ?? ""),
      mood: String(personality.mood ?? ""),
      gender: String(personality.gender ?? ""),
      creativeContext: String(personality.creativeContext || "default"),
      narrativeMode: personality.narrativeMode === true || personality.narrativeMode === 1,
      sourceQuery: String(personality.sourceQuery ?? ""),
      sourceUrls: listOrEmpty(personality.sourceUrls),
      researchSummary: String(personality.researchSummary ?? ""),
      researchSources: listOrEmpty(personality.researchSources),
    },
    behavior: {
      traits: listOrEmpty(personality.traits),
      quirks: listOrEmpty(personality.quirks),
      speechStyle: String(personality.speechStyle ?? ""),
      notablePhrases: listOrEmpty(personality.notablePhrases),
      behaviorRules: listOrEmpty(personality.behaviorRules),
      goals: listOrEmpty(personality.goals),
      values: listOrEmpty(personality.values),
    },
    cognition: {
      bigFiveProfile: objectOrEmpty(personality.bigFiveProfile),
      alignmentProfile: objectOrEmpty(personality.alignmentProfile),
      responseFocusProfile: {
        mode: focus.mode === "disabled"
          ? "disabled"
          : focus.mode === "custom" || lenses.length > 0
            ? "custom"
            : "auto",
        defaultLens: String(focus.defaultLens || "balanced"),
        lenses,
      },
    },
    expression: {
      expressionProfile: objectOrEmpty(personality.expressionProfile),
      expressionStyle: objectOrEmpty(personality.expressionStyle),
    },
    state: {
      moodBaseline: objectOrEmpty(personality.moodBaseline),
      moodSensitivity: typeof personality.moodSensitivity === "number" ? personality.moodSensitivity : 1,
      stateFlaws: objectOrEmpty(personality.stateFlaws),
    },
    voice: {
      profile: portableVoiceProfile(personality.voiceProfile),
      singingProfile: objectOrEmpty(personality.singingProfile),
    },
    presentation: {
      avatarImageUrl: String(personality.avatarImageUrl ?? ""),
    },
  };

  const provenance = legacyProvenance(contract.example);
  const normalized = normalizePersonaV2Envelope({
    schemaVersion: 1,
    personaId: Number(personality.id),
    revision: null,
    spec,
    provenance,
  }, contract);
  if (!normalized.ok) {
    const error = new TypeError(`Legacy persona cannot be represented by Persona V2 schema v1: ${JSON.stringify(normalized.issues)}`);
    error.issues = normalized.issues;
    throw error;
  }
  return normalized.value;
}
