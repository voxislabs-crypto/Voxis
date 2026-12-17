import { createHash } from "node:crypto";
import { buildPersonaV2EnvelopeFromLegacy } from "./personaV2LegacyAdapter.js";

function parseJson(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function parseArray(value) {
  const parsed = parseJson(value, []);
  return Array.isArray(parsed) ? parsed : [];
}

function parseObject(value) {
  const parsed = parseJson(value, {});
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}

function parseResearchSources(value) {
  return parseArray(value).filter((item) => item && typeof item === "object" && !Array.isArray(item));
}

function normalizeExpressionStyle(value) {
  const style = parseObject(value);
  const shaped = {
    ...style,
    sentenceStyle: String(style.sentenceStyle || "").trim(),
    interruptionRate: style.interruptionRate === null || style.interruptionRate === undefined || style.interruptionRate === ""
      ? 0.3
      : Number.isFinite(Number(style.interruptionRate)) ? Number(style.interruptionRate) : 0.3,
    energy: String(style.energy || "medium").trim() || "medium",
    rules: parseArray(style.rules),
  };
  const quirkDensity = Number(style.quirkDensity);
  if (Number.isFinite(quirkDensity)) shaped.quirkDensity = Math.min(1, Math.max(0, quirkDensity));
  const energyScore = Number(style.energyScore);
  if (Number.isFinite(energyScore)) shaped.energyScore = Math.min(1, Math.max(0, energyScore));
  return shaped;
}

function readLegacyPersonaRow(db, personaId, ownerId) {
  return db.prepare(`
    SELECT
      id, name, description, traits, quirks, mood,
      sourceQuery, sourceUrls, researchSummary, speechStyle,
      notablePhrases, researchSources, voiceProfile, behaviorRules,
      goals, coreValues, creativeContext, narrativeMode, moodBaseline,
      moodSensitivity, expressionProfile, bigFiveProfile, alignmentProfile,
      responseFocusProfile, expressionStyle, stateFlaws, gender,
      avatarImageUrl, singingProfile, ownerId
    FROM personalities
    WHERE id = ? AND ownerId = ?
  `).get(personaId, ownerId);
}

function mapLegacyRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.name,
    description: row.description,
    mood: row.mood,
    gender: row.gender,
    creativeContext: row.creativeContext,
    narrativeMode: row.narrativeMode === 1 || row.narrativeMode === true,
    sourceQuery: row.sourceQuery,
    sourceUrls: parseArray(row.sourceUrls),
    researchSummary: row.researchSummary,
    researchSources: parseResearchSources(row.researchSources),
    traits: parseArray(row.traits),
    quirks: parseArray(row.quirks),
    speechStyle: row.speechStyle,
    notablePhrases: parseArray(row.notablePhrases),
    behaviorRules: parseArray(row.behaviorRules),
    goals: parseArray(row.goals),
    values: parseArray(row.coreValues),
    bigFiveProfile: parseObject(row.bigFiveProfile),
    alignmentProfile: parseObject(row.alignmentProfile),
    responseFocusProfile: parseObject(row.responseFocusProfile),
    expressionProfile: parseObject(row.expressionProfile),
    expressionStyle: normalizeExpressionStyle(row.expressionStyle),
    moodBaseline: parseObject(row.moodBaseline),
    moodSensitivity: Number(row.moodSensitivity),
    stateFlaws: parseObject(row.stateFlaws),
    voiceProfile: parseObject(row.voiceProfile),
    singingProfile: parseObject(row.singingProfile),
    avatarImageUrl: row.avatarImageUrl,
    ownerId: Number(row.ownerId),
  };
}

function serialize(value) {
  return JSON.stringify(value ?? null);
}

function currentEnvelope(db, personaId, ownerId, contract) {
  const row = readLegacyPersonaRow(db, personaId, ownerId);
  if (!row) {
    const error = new Error("Persona not found for the authenticated owner.");
    error.code = "PERSONA_NOT_FOUND";
    throw error;
  }
  return buildPersonaV2EnvelopeFromLegacy(mapLegacyRow(row), contract);
}

export function readPersonaV2Envelope(db, personaId, ownerId, contract) {
  return currentEnvelope(db, personaId, ownerId, contract);
}

/**
 * Applies only authored PersonaSpec v1 columns. Runtime state, provider config,
 * generated prompts, voice clone assets, prosody/sample artifacts, voiceTags,
 * and vocal mannerisms are deliberately left untouched.
 *
 * Must be called inside the workspace store's synchronous SQLite transaction.
 */
export function applyPersonaV2Workspace({ db, workspace, actorId, contract }) {
  const ownerId = Number(workspace.ownerId);
  if (!Number.isInteger(ownerId) || ownerId <= 0 || Number(actorId) !== ownerId) {
    const error = new Error("Only the workspace owner can apply this persona revision.");
    error.code = "PERSONA_OWNER_MISMATCH";
    throw error;
  }

  const spec = workspace.workingEnvelope?.spec;
  if (!spec || typeof spec !== "object") throw new TypeError("Workspace has no canonical PersonaSpec.");

  if (workspace.operation === "MODIFY_PERSONA") {
    const current = currentEnvelope(db, workspace.personaId, ownerId, contract);
    const currentFingerprint = createHash("sha256").update(JSON.stringify(current)).digest("hex");
    if (!workspace.baseFingerprint || currentFingerprint !== workspace.baseFingerprint) {
      const error = new Error("The active persona changed after this workspace was opened. Reload it before applying.");
      error.code = "PERSONA_REVISION_CONFLICT";
      throw error;
    }

    const currentRow = readLegacyPersonaRow(db, workspace.personaId, ownerId);
    const currentVoiceProfile = parseObject(currentRow.voiceProfile);
    const nextVoiceProfile = {
      ...currentVoiceProfile,
      ...spec.voice.profile,
    };

    const result = db.prepare(`
      UPDATE personalities
      SET
        name = @name,
        description = @description,
        traits = @traits,
        quirks = @quirks,
        mood = @mood,
        sourceQuery = @sourceQuery,
        sourceUrls = @sourceUrls,
        researchSummary = @researchSummary,
        speechStyle = @speechStyle,
        notablePhrases = @notablePhrases,
        researchSources = @researchSources,
        voiceProfile = @voiceProfile,
        behaviorRules = @behaviorRules,
        goals = @goals,
        coreValues = @coreValues,
        creativeContext = @creativeContext,
        narrativeMode = @narrativeMode,
        moodBaseline = @moodBaseline,
        moodSensitivity = @moodSensitivity,
        expressionProfile = @expressionProfile,
        bigFiveProfile = @bigFiveProfile,
        alignmentProfile = @alignmentProfile,
        responseFocusProfile = @responseFocusProfile,
        expressionStyle = @expressionStyle,
        stateFlaws = @stateFlaws,
        gender = @gender,
        avatarImageUrl = @avatarImageUrl,
        singingProfile = @singingProfile
      WHERE id = @id AND ownerId = @ownerId
    `).run({
      id: workspace.personaId,
      ownerId,
      name: spec.identity.name,
      description: spec.identity.description,
      traits: serialize(spec.behavior.traits),
      quirks: serialize(spec.behavior.quirks),
      mood: spec.identity.mood,
      sourceQuery: spec.identity.sourceQuery,
      sourceUrls: serialize(spec.identity.sourceUrls),
      researchSummary: spec.identity.researchSummary,
      speechStyle: spec.behavior.speechStyle,
      notablePhrases: serialize(spec.behavior.notablePhrases),
      researchSources: serialize(spec.identity.researchSources),
      voiceProfile: serialize(nextVoiceProfile),
      behaviorRules: serialize(spec.behavior.behaviorRules),
      goals: serialize(spec.behavior.goals),
      coreValues: serialize(spec.behavior.values),
      creativeContext: spec.identity.creativeContext,
      narrativeMode: spec.identity.narrativeMode ? 1 : 0,
      moodBaseline: serialize(spec.state.moodBaseline),
      moodSensitivity: spec.state.moodSensitivity,
      expressionProfile: serialize(spec.expression.expressionProfile),
      bigFiveProfile: serialize(spec.cognition.bigFiveProfile),
      alignmentProfile: serialize(spec.cognition.alignmentProfile),
      responseFocusProfile: serialize(spec.cognition.responseFocusProfile),
      expressionStyle: serialize(spec.expression.expressionStyle),
      stateFlaws: serialize(spec.state.stateFlaws),
      gender: spec.identity.gender,
      avatarImageUrl: spec.presentation?.avatarImageUrl || "",
      singingProfile: serialize(spec.voice.singingProfile),
    });
    if (result.changes !== 1) {
      const error = new Error("Persona update did not affect exactly one owner-scoped record.");
      error.code = "PERSONA_REVISION_CONFLICT";
      throw error;
    }
    return { operation: "MODIFY_PERSONA", personaId: Number(workspace.personaId) };
  }

  if (workspace.operation === "CREATE_PERSONA") {
    const result = db.prepare(`
      INSERT INTO personalities (
        name, description, traits, quirks, mood, systemPrompt,
        sourceQuery, sourceUrls, researchSummary, speechStyle,
        notablePhrases, researchSources, voiceProfile, behaviorRules,
        goals, coreValues, creativeContext, narrativeMode, moodBaseline,
        moodSensitivity, expressionProfile, bigFiveProfile, alignmentProfile,
        responseFocusProfile, expressionStyle, stateFlaws, gender,
        avatarImageUrl, singingProfile, ownerId
      ) VALUES (
        @name, @description, @traits, @quirks, @mood, '',
        @sourceQuery, @sourceUrls, @researchSummary, @speechStyle,
        @notablePhrases, @researchSources, @voiceProfile, @behaviorRules,
        @goals, @coreValues, @creativeContext, @narrativeMode, @moodBaseline,
        @moodSensitivity, @expressionProfile, @bigFiveProfile, @alignmentProfile,
        @responseFocusProfile, @expressionStyle, @stateFlaws, @gender,
        @avatarImageUrl, @singingProfile, @ownerId
      )
    `).run({
      ownerId,
      name: spec.identity.name,
      description: spec.identity.description,
      traits: serialize(spec.behavior.traits),
      quirks: serialize(spec.behavior.quirks),
      mood: spec.identity.mood,
      sourceQuery: spec.identity.sourceQuery,
      sourceUrls: serialize(spec.identity.sourceUrls),
      researchSummary: spec.identity.researchSummary,
      speechStyle: spec.behavior.speechStyle,
      notablePhrases: serialize(spec.behavior.notablePhrases),
      researchSources: serialize(spec.identity.researchSources),
      voiceProfile: serialize(spec.voice.profile),
      behaviorRules: serialize(spec.behavior.behaviorRules),
      goals: serialize(spec.behavior.goals),
      coreValues: serialize(spec.behavior.values),
      creativeContext: spec.identity.creativeContext,
      narrativeMode: spec.identity.narrativeMode ? 1 : 0,
      moodBaseline: serialize(spec.state.moodBaseline),
      moodSensitivity: spec.state.moodSensitivity,
      expressionProfile: serialize(spec.expression.expressionProfile),
      bigFiveProfile: serialize(spec.cognition.bigFiveProfile),
      alignmentProfile: serialize(spec.cognition.alignmentProfile),
      responseFocusProfile: serialize(spec.cognition.responseFocusProfile),
      expressionStyle: serialize(spec.expression.expressionStyle),
      stateFlaws: serialize(spec.state.stateFlaws),
      gender: spec.identity.gender,
      avatarImageUrl: spec.presentation?.avatarImageUrl || "",
      singingProfile: serialize(spec.voice.singingProfile),
    });
    return { operation: "CREATE_PERSONA", personaId: Number(result.lastInsertRowid) };
  }

  throw new TypeError("Unsupported Persona V2 workspace operation.");
}
