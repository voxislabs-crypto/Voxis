import db from "../db/db.js";
import { normalizeInterruptionRate } from "../services/personalityFieldNormalization.js";

function parseJsonArray(value) {
  if (Array.isArray(value)) {
    return value;
  }

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObject(value, fallback = {}) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value;
  }

  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function parseResearchSources(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item) => item && typeof item === "object")
      : [];
  } catch {
    return [];
  }
}

function narrativeModeToDb(value) {
  return value === true || value === 1 ? 1 : 0;
}

function narrativeModeFromRow(value) {
  return value === 1 || value === true;
}

function normalizeRow(row) {
  if (!row) {
    return null;
  }

  return {
    ...row,
    traits: parseJsonArray(row.traits),
    quirks: parseJsonArray(row.quirks),
    sourceUrls: parseJsonArray(row.sourceUrls),
    notablePhrases: parseJsonArray(row.notablePhrases),
    researchSources: parseResearchSources(row.researchSources),
    behaviorRules: parseJsonArray(row.behaviorRules),
    goals: parseJsonArray(row.goals),
    values: parseJsonArray(row.coreValues),
    creativeContext: row.creativeContext || "default",
    narrativeMode: narrativeModeFromRow(row.narrativeMode),
    moodBaseline: parseJsonObject(row.moodBaseline, {}),
    moodState: parseJsonObject(row.moodState, {}),
    moodSensitivity: typeof row.moodSensitivity === "number" ? row.moodSensitivity : 1.0,
    expressionProfile: parseJsonObject(row.expressionProfile, {
      preset: "auto",
      calmness: 0.5,
      intensity: 0.5,
      blinkRate: 0.5,
      gazeDrift: 0.5,
    }),
    bigFiveProfile: parseJsonObject(row.bigFiveProfile, {
      openness: 0.5,
      conscientiousness: 0.5,
      extraversion: 0.5,
      agreeableness: 0.5,
      neuroticism: 0.5,
    }),
    alignmentProfile: parseJsonObject(row.alignmentProfile, {
      enabled: false,
      alignment: "true_neutral",
    }),
    responseFocusProfile: parseJsonObject(row.responseFocusProfile, {
      defaultLens: "balanced",
      lenses: [],
    }),
    expressionStyle: (() => {
      const style = parseJsonObject(row.expressionStyle, {});
      const shaped = {
        ...style,
        sentenceStyle: String(style.sentenceStyle || "").trim(),
        interruptionRate: normalizeInterruptionRate(style.interruptionRate),
        energy: String(style.energy || "medium").trim() || "medium",
        rules: parseJsonArray(style.rules),
      };
      const quirkDensity = Number(style.quirkDensity);
      if (Number.isFinite(quirkDensity)) {
        shaped.quirkDensity = Math.min(1, Math.max(0, quirkDensity));
      }
      const energyScore = Number(style.energyScore);
      if (Number.isFinite(energyScore)) {
        shaped.energyScore = Math.min(1, Math.max(0, energyScore));
      }
      return shaped;
    })(),
    voiceProfile: parseJsonObject(row.voiceProfile, {
      enabled: true,
      autoplay: false,
      engine: "auto",
      pitch: 1,
      rate: 1,
      preferredVoice: "alloy",
      providerVoice: "alloy",
      providerModel: "gpt-4o-mini-tts",
      piperModelPath: "",
      piperSpeaker: null,
    }),
    prosodyTemplate: parseJsonObject(row.prosodyTemplate, {}),
    prosodyTemplatePath: String(row.prosodyTemplatePath || "").trim(),
    prosodySourceUrl: String(row.prosodySourceUrl || "").trim(),
    prosodyUpdatedAt: String(row.prosodyUpdatedAt || "").trim(),
    voiceSampleAnalysis: parseJsonObject(row.voiceSampleAnalysis, {}),
    voiceSampleSelectedAt: String(row.voiceSampleSelectedAt || "").trim(),
    gender: String(row.gender || "").trim(),
    avatarImageUrl: String(row.avatarImageUrl || "").trim(),
    singingProfile: parseJsonObject(row.singingProfile, {}),
    emotionDrift: parseJsonObject(row.emotionDrift, {}),
    llmConfig: parseJsonObject(row.llmConfig, {}),
    stateFlaws: parseJsonObject(row.stateFlaws, {
      intoxication: {
        enabled: false,
        level: 0,
        decayPerTurn: 0.02,
        triggerGain: 0.12,
        triggerKeywords: ["drink", "drunk", "alcohol", "whiskey", "vodka", "beer", "wine", "buzzed"],
      },
    }),
    vocalMannerisms: (() => {
      const raw = parseJsonObject(row.vocalMannerisms, {});
      return {
        frequency: Number(raw.frequency ?? 0.15),
        items: Array.isArray(raw.items) ? raw.items : [],
        sfxTags: Array.isArray(raw.sfxTags) ? raw.sfxTags : [],
        sfxMode: raw.sfxMode === "contextual" ? "contextual" : "random",
        sfxFrequency: Number.isFinite(Number(raw.sfxFrequency)) ? Number(raw.sfxFrequency) : 0.25,
        sfxPlacement: raw.sfxPlacement || "random",
        sfxEarlyOffset: Number.isFinite(Number(raw.sfxEarlyOffset)) ? Number(raw.sfxEarlyOffset) : 0.2,
      };
    })(),
  };
}

export function createPersonality(personality) {
  const statement = db.prepare(`
    INSERT INTO personalities (
      name,
      description,
      traits,
      quirks,
      mood,
      systemPrompt,
      sourceQuery,
      sourceUrls,
      researchSummary,
      speechStyle,
      notablePhrases,
      researchSources,
      voiceProfile,
      behaviorRules,
      goals,
      coreValues,
      creativeContext,
      narrativeMode,
      moodBaseline,
      moodState,
      moodSensitivity,
      expressionProfile,
      bigFiveProfile,
      alignmentProfile,
      responseFocusProfile,
      expressionStyle,
      stateFlaws,
      vocalMannerisms,
      gender,
      avatarImageUrl,
      ownerId
    )
    VALUES (
      @name,
      @description,
      @traits,
      @quirks,
      @mood,
      @systemPrompt,
      @sourceQuery,
      @sourceUrls,
      @researchSummary,
      @speechStyle,
      @notablePhrases,
      @researchSources,
      @voiceProfile,
      @behaviorRules,
      @goals,
      @coreValues,
      @creativeContext,
      @narrativeMode,
      @moodBaseline,
      @moodState,
      @moodSensitivity,
      @expressionProfile,
      @bigFiveProfile,
      @alignmentProfile,
      @responseFocusProfile,
      @expressionStyle,
      @stateFlaws,
      @vocalMannerisms,
      @gender,
      @avatarImageUrl,
      @ownerId
    )
  `);

  const result = statement.run({
    ...personality,
    traits: JSON.stringify(personality.traits),
    quirks: JSON.stringify(personality.quirks),
    sourceUrls: JSON.stringify(personality.sourceUrls || []),
    notablePhrases: JSON.stringify(personality.notablePhrases || []),
    researchSources: JSON.stringify(personality.researchSources || []),
    voiceProfile: JSON.stringify(personality.voiceProfile || {}),
    behaviorRules: JSON.stringify(personality.behaviorRules || []),
    goals: JSON.stringify(personality.goals || []),
    coreValues: JSON.stringify(personality.values || []),
    creativeContext: personality.creativeContext || "default",
    narrativeMode: narrativeModeToDb(personality.narrativeMode),
    moodBaseline: JSON.stringify(personality.moodBaseline || {}),
    moodState: JSON.stringify(personality.moodState || {}),
    moodSensitivity: typeof personality.moodSensitivity === "number" ? personality.moodSensitivity : 1.0,
    expressionProfile: JSON.stringify(personality.expressionProfile || {}),
    bigFiveProfile: JSON.stringify(personality.bigFiveProfile || {}),
    alignmentProfile: JSON.stringify(personality.alignmentProfile || {}),
    responseFocusProfile: JSON.stringify(personality.responseFocusProfile || {}),
    expressionStyle: JSON.stringify(personality.expressionStyle || {}),
    stateFlaws: JSON.stringify(personality.stateFlaws || {}),
    vocalMannerisms: JSON.stringify(personality.vocalMannerisms || {}),
    gender: String(personality.gender || "").trim(),
    avatarImageUrl: String(personality.avatarImageUrl || "").trim(),
    ownerId: personality.ownerId || null,
  });

  return getPersonalityById(result.lastInsertRowid);
}

// System row for the Voxis guide. ownerId -1 stays out of owner lists and
// is not claimed by claimLegacyPersonalities, which only updates NULL owners.
export const VOXIS_GUIDE_STORE_SOURCE = "voxis-guide-store";
export const VOXIS_GUIDE_STORE_OWNER_ID = -1;

export function ensureVoxisGuideStore() {
  const existing = db.prepare(`
    SELECT id
    FROM personalities
    WHERE sourceQuery = ? AND ownerId = ?
    ORDER BY id ASC
    LIMIT 1
  `).get(VOXIS_GUIDE_STORE_SOURCE, VOXIS_GUIDE_STORE_OWNER_ID);
  if (existing?.id) {
    return getPersonalityById(existing.id);
  }

  const calm = { valence: 0.1, arousal: -0.1, dominance: 0.15 };
  return createPersonality({
    name: "Voxis Guide",
    description: "System mood and user-model store for the Voxis guide. Not a chat persona.",
    traits: ["system"],
    quirks: [],
    mood: "calm",
    systemPrompt: "",
    sourceQuery: VOXIS_GUIDE_STORE_SOURCE,
    researchSummary: "",
    speechStyle: "",
    creativeContext: "system",
    moodBaseline: calm,
    moodState: { ...calm },
    ownerId: VOXIS_GUIDE_STORE_OWNER_ID,
  });
}

export function getAllPersonalities(ownerId = null) {
  const statement = ownerId
    ? db.prepare(`
        SELECT
          id, name, description, traits, quirks, mood, systemPrompt,
          sourceQuery, sourceUrls, researchSummary, speechStyle,
          notablePhrases, researchSources, voiceProfile, behaviorRules,
          goals, coreValues, creativeContext, narrativeMode, moodBaseline, moodState,
          moodSensitivity, expressionProfile, bigFiveProfile, alignmentProfile, responseFocusProfile, expressionStyle, stateFlaws, vocalMannerisms,
          prosodyTemplate, prosodyTemplatePath, prosodySourceUrl, prosodyUpdatedAt,
          voiceSampleAnalysis, voiceSampleSelectedAt, gender, avatarImageUrl, singingProfile, emotionDrift, llmConfig, ownerId
        FROM personalities
        WHERE ownerId = ?
        ORDER BY id DESC
      `)
    : db.prepare(`
        SELECT
          id, name, description, traits, quirks, mood, systemPrompt,
          sourceQuery, sourceUrls, researchSummary, speechStyle,
          notablePhrases, researchSources, voiceProfile, behaviorRules,
          goals, coreValues, creativeContext, narrativeMode, moodBaseline, moodState,
          moodSensitivity, expressionProfile, bigFiveProfile, alignmentProfile, responseFocusProfile, expressionStyle, stateFlaws, vocalMannerisms,
          prosodyTemplate, prosodyTemplatePath, prosodySourceUrl, prosodyUpdatedAt,
          voiceSampleAnalysis, voiceSampleSelectedAt, gender, avatarImageUrl, singingProfile, emotionDrift, llmConfig, ownerId
        FROM personalities
        ORDER BY id DESC
      `);
  const rows = ownerId ? statement.all(ownerId) : statement.all();
  return rows.map(normalizeRow);
}

export function getLegacyPersonalityCount() {
  const row = db.prepare(`SELECT COUNT(*) AS count FROM personalities WHERE ownerId IS NULL`).get();
  return Number(row?.count || 0);
}

export function getPersonalityCountByOwner(ownerId) {
  const numericOwnerId = Number(ownerId);
  if (!Number.isInteger(numericOwnerId) || numericOwnerId <= 0) {
    return 0;
  }

  const row = db
    .prepare(`SELECT COUNT(*) AS count FROM personalities WHERE ownerId = ?`)
    .get(numericOwnerId);

  return Number(row?.count || 0);
}

export function transferPersonalitiesToOwner({ fromOwnerId, toOwnerId, includeLegacy = false } = {}) {
  const sourceOwnerId = Number(fromOwnerId);
  const targetOwnerId = Number(toOwnerId);

  if (!Number.isInteger(sourceOwnerId) || sourceOwnerId <= 0) {
    return 0;
  }
  if (!Number.isInteger(targetOwnerId) || targetOwnerId <= 0) {
    return 0;
  }
  if (sourceOwnerId === targetOwnerId) {
    return 0;
  }

  let changes = 0;

  const transferOwned = db.prepare(`
    UPDATE personalities
    SET ownerId = ?
    WHERE ownerId = ?
  `).run(targetOwnerId, sourceOwnerId);
  changes += Number(transferOwned?.changes || 0);

  if (includeLegacy) {
    const transferLegacy = db.prepare(`
      UPDATE personalities
      SET ownerId = ?
      WHERE ownerId IS NULL
    `).run(targetOwnerId);
    changes += Number(transferLegacy?.changes || 0);
  }

  return changes;
}

export function claimLegacyPersonalities(ownerId) {
  const numericOwnerId = Number(ownerId);
  if (!Number.isInteger(numericOwnerId) || numericOwnerId <= 0) {
    return 0;
  }

  const result = db.prepare(`
    UPDATE personalities
    SET ownerId = ?
    WHERE ownerId IS NULL
  `).run(numericOwnerId);

  return Number(result?.changes || 0);
}

export function getPersonalityById(id, ownerId = null) {
  const statement = ownerId
    ? db.prepare(`
        SELECT
          id, name, description, traits, quirks, mood, systemPrompt,
          sourceQuery, sourceUrls, researchSummary, speechStyle,
          notablePhrases, researchSources, voiceProfile, behaviorRules,
          goals, coreValues, creativeContext, narrativeMode, moodBaseline, moodState,
          moodSensitivity, expressionProfile, bigFiveProfile, alignmentProfile, responseFocusProfile, expressionStyle, stateFlaws, vocalMannerisms,
          prosodyTemplate, prosodyTemplatePath, prosodySourceUrl, prosodyUpdatedAt,
          voiceSampleAnalysis, voiceSampleSelectedAt, gender, avatarImageUrl, singingProfile, emotionDrift, llmConfig, ownerId
        FROM personalities
        WHERE id = ? AND ownerId = ?
      `)
    : db.prepare(`
        SELECT
          id, name, description, traits, quirks, mood, systemPrompt,
          sourceQuery, sourceUrls, researchSummary, speechStyle,
          notablePhrases, researchSources, voiceProfile, behaviorRules,
          goals, coreValues, creativeContext, narrativeMode, moodBaseline, moodState,
          moodSensitivity, expressionProfile, bigFiveProfile, alignmentProfile, responseFocusProfile, expressionStyle, stateFlaws, vocalMannerisms,
          prosodyTemplate, prosodyTemplatePath, prosodySourceUrl, prosodyUpdatedAt,
          voiceSampleAnalysis, voiceSampleSelectedAt, gender, avatarImageUrl, singingProfile, emotionDrift, llmConfig, ownerId
        FROM personalities
        WHERE id = ?
      `);

  const row = ownerId ? statement.get(id, ownerId) : statement.get(id);
  return normalizeRow(row);
}

export function updatePersonalityVoiceProfile(id, voiceProfile) {
  const statement = db.prepare(`
    UPDATE personalities
    SET voiceProfile = ?
    WHERE id = ?
  `);

  statement.run(JSON.stringify(voiceProfile), id);
  return getPersonalityById(id);
}

export function updatePersonalityProsodyTemplate(id, { template, templatePath, sourceUrl, updatedAt }) {
  const statement = db.prepare(`
    UPDATE personalities
    SET prosodyTemplate = ?, prosodyTemplatePath = ?, prosodySourceUrl = ?, prosodyUpdatedAt = ?
    WHERE id = ?
  `);

  statement.run(
    JSON.stringify(template || {}),
    String(templatePath || "").trim(),
    String(sourceUrl || "").trim(),
    String(updatedAt || "").trim(),
    id,
  );

  return getPersonalityById(id);
}

export function updatePersonalityVoiceSampleAnalysis(id, { analysis }) {
  const statement = db.prepare(`
    UPDATE personalities
    SET voiceSampleAnalysis = ?
    WHERE id = ?
  `);

  statement.run(JSON.stringify(analysis || {}), id);
  return getPersonalityById(id);
}

export function confirmPersonalityVoiceSampleSelection(id, { selectedSample, selectedAt, nextVoiceProfile }) {
  const statement = db.prepare(`
    UPDATE personalities
    SET voiceProfile = ?, voiceSampleSelectedAt = ?
    WHERE id = ?
  `);

  statement.run(
    JSON.stringify({
      ...(nextVoiceProfile || {}),
      selectedVoiceSample: selectedSample || null,
    }),
    String(selectedAt || "").trim(),
    id,
  );

  return getPersonalityById(id);
}

export function updatePersonality(id, personality) {
  const statement = db.prepare(`
    UPDATE personalities
    SET
      name = @name,
      description = @description,
      traits = @traits,
      quirks = @quirks,
      mood = @mood,
      systemPrompt = @systemPrompt,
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
      moodState = @moodState,
      moodSensitivity = @moodSensitivity,
      expressionProfile = @expressionProfile,
      bigFiveProfile = @bigFiveProfile,
      alignmentProfile = @alignmentProfile,
      responseFocusProfile = @responseFocusProfile,
      expressionStyle = @expressionStyle,
      stateFlaws = @stateFlaws,
      vocalMannerisms = @vocalMannerisms,
      gender = @gender,
      avatarImageUrl = @avatarImageUrl,
      singingProfile = @singingProfile,
      emotionDrift = @emotionDrift,
      llmConfig = @llmConfig
    WHERE id = @id
  `);

  statement.run({
    id,
    ...personality,
    traits: JSON.stringify(personality.traits || []),
    quirks: JSON.stringify(personality.quirks || []),
    sourceUrls: JSON.stringify(personality.sourceUrls || []),
    notablePhrases: JSON.stringify(personality.notablePhrases || []),
    researchSources: JSON.stringify(personality.researchSources || []),
    voiceProfile: JSON.stringify(personality.voiceProfile || {}),
    behaviorRules: JSON.stringify(personality.behaviorRules || []),
    goals: JSON.stringify(personality.goals || []),
    coreValues: JSON.stringify(personality.values || []),
    creativeContext: personality.creativeContext || "default",
    narrativeMode: narrativeModeToDb(personality.narrativeMode),
    moodBaseline: JSON.stringify(personality.moodBaseline || {}),
    moodState: JSON.stringify(personality.moodState || {}),
    moodSensitivity:
      typeof personality.moodSensitivity === "number" ? personality.moodSensitivity : 1.0,
    expressionProfile: JSON.stringify(personality.expressionProfile || {}),
    bigFiveProfile: JSON.stringify(personality.bigFiveProfile || {}),
    alignmentProfile: JSON.stringify(personality.alignmentProfile || {}),
    responseFocusProfile: JSON.stringify(personality.responseFocusProfile || {}),
    expressionStyle: JSON.stringify(personality.expressionStyle || {}),
    stateFlaws: JSON.stringify(personality.stateFlaws || {}),
    vocalMannerisms: JSON.stringify(personality.vocalMannerisms || {}),
    gender: String(personality.gender || "").trim(),
    avatarImageUrl: String(personality.avatarImageUrl || "").trim(),
    singingProfile: JSON.stringify(personality.singingProfile || {}),
    emotionDrift: JSON.stringify(personality.emotionDrift || {}),
    llmConfig: JSON.stringify(personality.llmConfig || {}),
  });

  return getPersonalityById(id);
}

export function updateEmotionDrift(id, driftState) {
  db.prepare(`UPDATE personalities SET emotionDrift = ? WHERE id = ?`).run(
    JSON.stringify(driftState || {}),
    id,
  );
}

export function updateMoodState(id, moodState) {
  db.prepare(`UPDATE personalities SET moodState = ? WHERE id = ?`).run(
    JSON.stringify(moodState),
    id,
  );
}

export function updateStateFlaws(id, stateFlaws) {
  db.prepare(`UPDATE personalities SET stateFlaws = ? WHERE id = ?`).run(
    JSON.stringify(stateFlaws || {}),
    id,
  );
}

export function resetPersonalityState(id, moodState) {
  db.prepare(`UPDATE personalities SET moodState = ? WHERE id = ?`).run(
    JSON.stringify(moodState || {}),
    id,
  );

  return getPersonalityById(id);
}

function tableExists(name) {
  return Boolean(db.prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name));
}

function deleteWhere(table, column, value, extraSql = "") {
  if (!tableExists(table)) return;
  db.prepare(`DELETE FROM ${table} WHERE ${column} = ?${extraSql}`).run(value);
}

// Tables that hold persona-scoped child rows, including every foreign key
// referencing personalities(id) with no ON DELETE CASCADE (chat_messages,
// personality_memory, chat_attachments, persona_preferences,
// personality_user_mood, user_context_models, memory_keyword_index,
// memory_council_reviews, ...). With PRAGMA foreign_keys=ON, a bare
// `DELETE FROM personalities` throws `FOREIGN KEY constraint failed`.
export function deletePersonality(id) {
  const personalityId = Number(id);
  const run = db.transaction(() => {
    // chat_attachments references BOTH personalities and chat_messages, and
    // has no ON DELETE CASCADE; remove attachments before deleting messages.
    if (tableExists("chat_attachments")) {
      db.prepare(`DELETE FROM chat_attachments WHERE personality_id = ?`).run(personalityId);
      db.prepare(
        `DELETE FROM chat_attachments WHERE message_id IN (SELECT id FROM chat_messages WHERE personalityId = ?)`,
      ).run(personalityId);
    }

    deleteWhere("chat_messages", "personalityId", personalityId);

    // Memory-council rows keyed to this persona (no FK, but avoid orphans).
    // Run before deleting personality_memory / memory_council_reviews.
    if (tableExists("memory_council_reviews")) {
      if (tableExists("memory_decisions")) {
        db.prepare(
          `DELETE FROM memory_decisions
           WHERE memory_id IN (SELECT id FROM personality_memory WHERE personalityId = ?)
              OR review_id IN (SELECT review_id FROM memory_council_reviews WHERE personality_id = ?)`,
        ).run(personalityId, personalityId);
      }
      db.prepare(`DELETE FROM memory_council_reviews WHERE personality_id = ?`).run(personalityId);
    } else {
      deleteWhere("memory_decisions", "memory_id", personalityId);
    }

    deleteWhere("personality_memory", "personalityId", personalityId);
    deleteWhere("memory_keyword_index", "personalityId", personalityId);
    deleteWhere("persona_preferences", "personalityId", personalityId);
    deleteWhere("personality_user_mood", "personalityId", personalityId);
    deleteWhere("user_context_models", "personalityId", personalityId);

    // Vision/visual memory: these cascade, but remove explicitly so ordering
    // never relies on pragma state. Cascaded media is removed before records.
    deleteWhere("visual_observations", "personalityId", personalityId);
    deleteWhere("vision_observation_records", "personalityId", personalityId);
    deleteWhere("vision_media", "personalityId", personalityId);

    // Non-FK leftovers keyed to this persona.
    deleteWhere("persona_shift_audits", "personalityId", personalityId);
    deleteWhere("voice_delivery_turns", "personalityId", personalityId);

    db.prepare(`DELETE FROM personalities WHERE id = ?`).run(personalityId);
  });
  run();
}

export function insertPersonaShiftAudit({
  personalityId,
  ownerId = null,
  action,
  magnitude = "",
  shifts = [],
  sentence = "",
  before = [],
  after = [],
  confirmedAt,
}) {
  const result = db.prepare(`
    INSERT INTO persona_shift_audits (
      personalityId, ownerId, action, magnitude, shifts, sentence, beforeJson, afterJson, confirmedAt
    ) VALUES (
      @personalityId, @ownerId, @action, @magnitude, @shifts, @sentence, @beforeJson, @afterJson, @confirmedAt
    )
  `).run({
    personalityId: Number.isInteger(Number(personalityId)) ? Number(personalityId) : null,
    ownerId: Number.isInteger(Number(ownerId)) ? Number(ownerId) : null,
    action: String(action || "update_persona"),
    magnitude: String(magnitude || ""),
    shifts: JSON.stringify(shifts || []),
    sentence: String(sentence || ""),
    beforeJson: JSON.stringify(before || []),
    afterJson: JSON.stringify(after || []),
    confirmedAt: String(confirmedAt || new Date().toISOString()),
  });

  return {
    id: Number(result.lastInsertRowid),
    personalityId: Number(personalityId),
    action: String(action || "update_persona"),
    magnitude: String(magnitude || ""),
    sentence: String(sentence || ""),
    confirmedAt: String(confirmedAt || ""),
  };
}

