import Database from "better-sqlite3";
import path from "path";
import { fileURLToPath } from "url";
import { applyDualRegulatorSchema } from "../services/dualRegulatorSchema.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const databasePath = process.env.VOXIS_SQLITE_PATH
  ? path.resolve(process.env.VOXIS_SQLITE_PATH)
  : path.join(__dirname, "..", "voxis.sqlite");

const db = new Database(databasePath);

db.pragma("journal_mode = WAL");

function hasColumn(tableName, columnName) {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all();
  return columns.some((column) => column.name === columnName);
}

function ensureColumn(tableName, columnName, definition) {
  if (!hasColumn(tableName, columnName)) {
    try {
      db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
    } catch (error) {
      // When multiple processes bootstrap simultaneously, one may add the column
      // between the check and ALTER TABLE in another process.
      if (hasColumn(tableName, columnName)) {
        return;
      }
      throw error;
    }
  }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS personalities (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    traits TEXT NOT NULL,
    quirks TEXT NOT NULL,
    mood TEXT NOT NULL,
    systemPrompt TEXT NOT NULL
  )
`);

ensureColumn("personalities", "sourceQuery", "TEXT NOT NULL DEFAULT ''");
ensureColumn("personalities", "sourceUrls", "TEXT NOT NULL DEFAULT '[]'");
ensureColumn("personalities", "researchSummary", "TEXT NOT NULL DEFAULT ''");
ensureColumn("personalities", "speechStyle", "TEXT NOT NULL DEFAULT ''");
ensureColumn("personalities", "notablePhrases", "TEXT NOT NULL DEFAULT '[]'");
ensureColumn("personalities", "researchSources", "TEXT NOT NULL DEFAULT '[]'");
ensureColumn(
  "personalities",
  "voiceProfile",
  `TEXT NOT NULL DEFAULT '{"enabled":true,"autoplay":false,"engine":"auto","pitch":1,"rate":1,"preferredVoice":"","providerVoice":"alloy","providerModel":"gpt-4o-mini-tts","piperModelPath":"","piperSpeaker":null}'`,
);
ensureColumn("personalities", "behaviorRules", "TEXT NOT NULL DEFAULT '[]'");
ensureColumn("personalities", "goals", "TEXT NOT NULL DEFAULT '[]'");
ensureColumn("personalities", "coreValues", "TEXT NOT NULL DEFAULT '[]'");
ensureColumn("personalities", "creativeContext", "TEXT NOT NULL DEFAULT 'default'");
ensureColumn("personalities", "narrativeMode", "INTEGER NOT NULL DEFAULT 0");
db.prepare("UPDATE personalities SET narrativeMode = 0 WHERE narrativeMode IS NULL").run();
ensureColumn("personalities", "moodBaseline", "TEXT NOT NULL DEFAULT '{}'");
ensureColumn("personalities", "moodState", "TEXT NOT NULL DEFAULT '{}'");
ensureColumn("personalities", "moodSensitivity", "REAL NOT NULL DEFAULT 1.0");
ensureColumn(
  "personalities",
  "expressionProfile",
  `TEXT NOT NULL DEFAULT '{"preset":"auto","calmness":0.5,"intensity":0.5,"blinkRate":0.5,"gazeDrift":0.5}'`,
);
ensureColumn(
  "personalities",
  "bigFiveProfile",
  `TEXT NOT NULL DEFAULT '{"openness":0.5,"conscientiousness":0.5,"extraversion":0.5,"agreeableness":0.5,"neuroticism":0.5}'`,
);
ensureColumn(
  "personalities",
  "alignmentProfile",
  `TEXT NOT NULL DEFAULT '{"enabled":false,"alignment":"true_neutral"}'`,
);
ensureColumn(
  "personalities",
  "responseFocusProfile",
  `TEXT NOT NULL DEFAULT '{"defaultLens":"balanced","lenses":[]}'`,
);
ensureColumn(
  "personalities",
  "expressionStyle",
  `TEXT NOT NULL DEFAULT '{"sentenceStyle":"","interruptionRate":0.3,"energy":"medium","rules":[]}'`,
);
ensureColumn("personalities", "prosodyTemplate", "TEXT NOT NULL DEFAULT '{}'");
ensureColumn("personalities", "prosodyTemplatePath", "TEXT NOT NULL DEFAULT ''");
ensureColumn("personalities", "prosodySourceUrl", "TEXT NOT NULL DEFAULT ''");
ensureColumn("personalities", "prosodyUpdatedAt", "TEXT NOT NULL DEFAULT ''");
ensureColumn("personalities", "voiceSampleAnalysis", "TEXT NOT NULL DEFAULT '{}'");
ensureColumn("personalities", "voiceSampleSelectedAt", "TEXT NOT NULL DEFAULT ''");
ensureColumn("personalities", "gender", "TEXT NOT NULL DEFAULT ''");
ensureColumn("personalities", "avatarImageUrl", "TEXT NOT NULL DEFAULT ''");
ensureColumn("personalities", "singingProfile", "TEXT NOT NULL DEFAULT '{}'");
ensureColumn("personalities", "emotionDrift", "TEXT NOT NULL DEFAULT '{}'");
// Per-personality LLM binding — used by the council/external API layer.
// Falls back to global config when empty.
ensureColumn("personalities", "llmConfig", "TEXT NOT NULL DEFAULT '{}'");
ensureColumn(
  "personalities",
  "stateFlaws",
  `TEXT NOT NULL DEFAULT '{"intoxication":{"enabled":false,"level":0,"decayPerTurn":0.02,"triggerGain":0.12,"triggerKeywords":["drink","drunk","alcohol","whiskey","vodka","beer","wine","buzzed"]}}'`,
);
ensureColumn(
  "personalities",
  "vocalMannerisms",
  `TEXT NOT NULL DEFAULT '{"frequency":0.15,"items":[],"sfxTags":[],"sfxFrequency":0.25,"sfxPlacement":"random"}'`,
);

// ── Voice clone metadata ─────────────────────────────────────────────────────
// Stores which clone engine is active and where reference files live on disk.
// Audio/model files are stored as files; only paths are persisted here.
ensureColumn("personalities", "cloneEngine", "TEXT NOT NULL DEFAULT ''");
ensureColumn("personalities", "cloneReferenceClipPath", "TEXT NOT NULL DEFAULT ''");
ensureColumn("personalities", "cloneRvcPackId", "INTEGER");
ensureColumn("personalities", "cloneUpdatedAt", "TEXT NOT NULL DEFAULT ''");

// ── RVC Voice Packs ──────────────────────────────────────────────────────────
// Pre-trained RVC models that can be linked to any persona as a voice pack.
db.exec(`
  CREATE TABLE IF NOT EXISTS rvc_voice_packs (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    modelPath TEXT NOT NULL,
    samplePath TEXT NOT NULL DEFAULT '',
    ownerId INTEGER,
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY,
    personalityId INTEGER NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (personalityId) REFERENCES personalities(id)
  )
`);

ensureColumn("chat_messages", "userId", "INTEGER");
ensureColumn("chat_messages", "mode", "TEXT NOT NULL DEFAULT ''");
ensureColumn("chat_messages", "embedding", "TEXT NOT NULL DEFAULT ''");
ensureColumn("chat_messages", "embeddingModel", "TEXT NOT NULL DEFAULT ''");
ensureColumn("chat_messages", "deliveryStatus", "TEXT NOT NULL DEFAULT ''");

db.exec(`
  CREATE TABLE IF NOT EXISTS voice_delivery_turns (
    turnId TEXT PRIMARY KEY,
    ownerId INTEGER,
    personalityId INTEGER NOT NULL,
    userMessageId INTEGER NOT NULL,
    assistantMessageId INTEGER,
    segments TEXT NOT NULL DEFAULT '[]',
    acknowledged INTEGER NOT NULL DEFAULT 0,
    generationFinished INTEGER NOT NULL DEFAULT 0,
    prepared TEXT NOT NULL,
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`);
ensureColumn("voice_delivery_turns", "generationFinished", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("voice_delivery_turns", "turnStatus", "TEXT NOT NULL DEFAULT 'accepted'");
ensureColumn("voice_delivery_turns", "generatedText", "TEXT NOT NULL DEFAULT ''");

db.exec(`
  CREATE TABLE IF NOT EXISTS canonical_turns (
    turnId TEXT PRIMARY KEY,
    ownerId INTEGER,
    personalityId INTEGER NOT NULL,
    channel TEXT NOT NULL CHECK (channel IN ('text', 'voice')),
    lifecycle TEXT NOT NULL CHECK (lifecycle IN ('received', 'validated', 'accepted', 'generating', 'completed', 'cancelled', 'failed', 'aborted')),
    deliveryLifecycle TEXT NOT NULL DEFAULT 'pending',
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    acceptedAt TEXT,
    preparedAt TEXT,
    generatingAt TEXT,
    terminalAt TEXT,
    snapshot TEXT NOT NULL DEFAULT '{}',
    terminalReason TEXT NOT NULL DEFAULT '',
    updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_canonical_turns_owner_created
    ON canonical_turns(ownerId, createdAt DESC);
  CREATE INDEX IF NOT EXISTS idx_canonical_turns_persona_created
    ON canonical_turns(personalityId, createdAt DESC);
  CREATE TABLE IF NOT EXISTS canonical_turn_events (
    id INTEGER PRIMARY KEY,
    turnId TEXT NOT NULL,
    fromState TEXT,
    toState TEXT NOT NULL,
    occurredAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    detail TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (turnId) REFERENCES canonical_turns(turnId) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_canonical_turn_events_turn
    ON canonical_turn_events(turnId, id ASC);
`);


db.exec(`
  CREATE INDEX IF NOT EXISTS idx_chat_messages_personality_id
  ON chat_messages (personalityId, id DESC)
`);

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_chat_messages_user_personality
  ON chat_messages (userId, personalityId, id DESC)
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS personality_memory (
    id INTEGER PRIMARY KEY,
    personalityId INTEGER NOT NULL,
    memoryType TEXT NOT NULL DEFAULT 'note',
    content TEXT NOT NULL,
    importance INTEGER NOT NULL DEFAULT 5,
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    lastAccessedAt TEXT,
    accessCount INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (personalityId) REFERENCES personalities(id)
  )
`);

ensureColumn("personality_memory", "embedding", "TEXT NOT NULL DEFAULT ''");
ensureColumn("personality_memory", "embeddingModel", "TEXT NOT NULL DEFAULT ''");
ensureColumn("personality_memory", "enabled", "INTEGER NOT NULL DEFAULT 1");
// Existing databases already have createdAt. These two are new. ensureColumn
// checks PRAGMA table_info first, so a fresh database that just created the
// columns does not throw on ALTER TABLE.
ensureColumn("personality_memory", "lastAccessedAt", "TEXT");
ensureColumn("personality_memory", "accessCount", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("personality_memory", "scopeType", "TEXT NOT NULL DEFAULT 'legacy_unscoped'");
ensureColumn("personality_memory", "scopeUserId", "INTEGER");
ensureColumn("personality_memory", "sourceOccurredAt", "TEXT");
applyDualRegulatorSchema(db);

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_personality_memory_personality_id
  ON personality_memory (personalityId, importance DESC, id DESC)
`);
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_personality_memory_user_scope
  ON personality_memory (personalityId, scopeType, scopeUserId, enabled, importance DESC, id DESC)
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS memory_keyword_index (
    keyword TEXT NOT NULL,
    memoryId INTEGER NOT NULL,
    personalityId INTEGER NOT NULL,
    PRIMARY KEY (keyword, memoryId)
  )
`);

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_memory_keyword_personality
  ON memory_keyword_index (personalityId, keyword)
`);

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_memory_keyword_memory
  ON memory_keyword_index (memoryId)
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    displayName TEXT NOT NULL,
    ageBand TEXT NOT NULL DEFAULT 'adult',
    locale TEXT NOT NULL DEFAULT 'en-US',
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS user_profiles (
    userId INTEGER PRIMARY KEY,
    defaultMode TEXT NOT NULL DEFAULT 'scientist',
    safetyTier TEXT NOT NULL DEFAULT 'standard',
    performanceTier TEXT NOT NULL DEFAULT 'light',
    voiceNarrationEnabled INTEGER NOT NULL DEFAULT 0,
    supervisedAdvancedMode INTEGER NOT NULL DEFAULT 0,
    parentEmailOptional TEXT NOT NULL DEFAULT '',
    parentalConsentRequired INTEGER NOT NULL DEFAULT 0,
    parentalConsentVerifiedAt TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (userId) REFERENCES users(id)
  )
`);

ensureColumn("user_profiles", "performanceTier", "TEXT NOT NULL DEFAULT 'light'");
ensureColumn("user_profiles", "voiceNarrationEnabled", "INTEGER NOT NULL DEFAULT 0");

// Clerk integration
ensureColumn("users", "clerkId", "TEXT NOT NULL DEFAULT ''");
ensureColumn("personalities", "ownerId", "INTEGER");

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_users_age_band
  ON users (ageBand, id DESC)
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS user_memory (
    id INTEGER PRIMARY KEY,
    userId INTEGER NOT NULL,
    memoryType TEXT NOT NULL DEFAULT 'preference',
    content TEXT NOT NULL,
    importance INTEGER NOT NULL DEFAULT 5,
    embedding TEXT NOT NULL DEFAULT '',
    embeddingModel TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (userId) REFERENCES users(id)
  )
`);
ensureColumn("user_memory", "scopeType", "TEXT NOT NULL DEFAULT 'legacy_unscoped'");
ensureColumn("user_memory", "scopePersonalityId", "INTEGER");
ensureColumn("user_memory", "sourceOccurredAt", "TEXT");

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_user_memory_user_id
  ON user_memory (userId, importance DESC, id DESC)
`);
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_user_memory_persona_scope
  ON user_memory (userId, scopeType, scopePersonalityId, importance DESC, id DESC)
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS memory_candidates (
    candidateId TEXT PRIMARY KEY,
    targetType TEXT NOT NULL,
    targetId INTEGER NOT NULL,
    content TEXT NOT NULL,
    normalizedContent TEXT NOT NULL,
    memoryType TEXT NOT NULL DEFAULT 'note',
    importance INTEGER NOT NULL DEFAULT 5,
    sourceModality TEXT NOT NULL,
    sourceTurnId TEXT,
    extractorName TEXT NOT NULL,
    extractorVersion TEXT NOT NULL DEFAULT '1',
    confidence REAL,
    provenanceClass TEXT NOT NULL DEFAULT 'unknown',
    evidenceSummary TEXT NOT NULL DEFAULT '',
    affectSnapshotJson TEXT NOT NULL DEFAULT '',
    lifecycleStatus TEXT NOT NULL DEFAULT 'pending',
    promotedMemoryId INTEGER,
    retryCount INTEGER NOT NULL DEFAULT 0,
    lastError TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL,
    resolvedAt TEXT,
    duplicateHash TEXT NOT NULL
  )
`);

ensureColumn("memory_candidates", "scopeType", "TEXT NOT NULL DEFAULT 'legacy_unscoped'");
ensureColumn("memory_candidates", "scopePersonalityId", "INTEGER");
ensureColumn("memory_candidates", "scopeUserId", "INTEGER");
ensureColumn("memory_candidates", "sourceOccurredAt", "TEXT");
ensureColumn("memory_candidates", "resolvedAt", "TEXT");
ensureColumn("memory_candidates", "duplicateHash", "TEXT NOT NULL DEFAULT ''");
ensureColumn("memory_candidates", "promotedMemoryId", "INTEGER");
ensureColumn("memory_candidates", "retryCount", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("memory_candidates", "lastError", "TEXT NOT NULL DEFAULT ''");
ensureColumn("memory_candidates", "confidence", "REAL");
ensureColumn("memory_candidates", "affectSnapshotJson", "TEXT NOT NULL DEFAULT ''");

db.exec(`
  CREATE TABLE IF NOT EXISTS memory_scope_reassignment_audits (
    id INTEGER PRIMARY KEY,
    actorUserId INTEGER NOT NULL,
    recordType TEXT NOT NULL CHECK (recordType IN ('personality_memory', 'user_memory')),
    recordId INTEGER NOT NULL,
    previousScopeType TEXT NOT NULL,
    nextScopeType TEXT NOT NULL,
    scopeUserId INTEGER NOT NULL,
    scopePersonalityId INTEGER,
    linkedCandidateCount INTEGER NOT NULL DEFAULT 0,
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`);
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_memory_scope_reassignment_actor
  ON memory_scope_reassignment_audits (actorUserId, createdAt DESC, id DESC)
`);

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_memory_candidates_target_status
  ON memory_candidates (targetType, targetId, lifecycleStatus)
`);

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_memory_candidates_scoped_duplicate
  ON memory_candidates (
    targetType, targetId, scopeType, scopePersonalityId, scopeUserId,
    memoryType, duplicateHash
  )
`);

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_memory_candidates_source_turn
  ON memory_candidates (sourceTurnId)
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS visual_observations (
    id INTEGER PRIMARY KEY,
    userId INTEGER NOT NULL,
    personalityId INTEGER NOT NULL,
    content TEXT NOT NULL,
    modelDraft TEXT NOT NULL,
    sourceType TEXT NOT NULL DEFAULT 'vision_model',
    sourceModel TEXT NOT NULL DEFAULT '',
    approvedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    recordKind TEXT NOT NULL DEFAULT 'approved',
    observedAt TEXT NOT NULL DEFAULT '',
    expiresAt TEXT,
    confidence REAL,
    context TEXT NOT NULL DEFAULT '',
    subjectType TEXT NOT NULL DEFAULT 'unknown',
    embedding TEXT NOT NULL DEFAULT '',
    embeddingModel TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (personalityId) REFERENCES personalities(id) ON DELETE CASCADE
  )
`);

ensureColumn("visual_observations", "recordKind", "TEXT NOT NULL DEFAULT 'approved'");
ensureColumn("visual_observations", "observedAt", "TEXT NOT NULL DEFAULT ''");
ensureColumn("visual_observations", "expiresAt", "TEXT");
ensureColumn("visual_observations", "confidence", "REAL");
ensureColumn("visual_observations", "context", "TEXT NOT NULL DEFAULT ''");
ensureColumn("visual_observations", "subjectType", "TEXT NOT NULL DEFAULT 'unknown'");
ensureColumn("visual_observations", "embedding", "TEXT NOT NULL DEFAULT ''");
ensureColumn("visual_observations", "embeddingModel", "TEXT NOT NULL DEFAULT ''");
db.prepare(
  `UPDATE visual_observations
   SET observedAt = createdAt
   WHERE observedAt IS NULL OR observedAt = ''`,
).run();

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_visual_observations_owner
  ON visual_observations (userId, personalityId, createdAt DESC)
`);

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_visual_observations_expiry
  ON visual_observations (userId, personalityId, expiresAt)
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS vision_media (
    id TEXT PRIMARY KEY,
    userId INTEGER NOT NULL,
    personalityId INTEGER NOT NULL,
    relativePath TEXT NOT NULL,
    mimeType TEXT NOT NULL DEFAULT 'image/jpeg',
    byteSize INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expiresAt TEXT,
    FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (personalityId) REFERENCES personalities(id) ON DELETE CASCADE
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS vision_observation_records (
    id TEXT PRIMARY KEY,
    userId INTEGER NOT NULL,
    personalityId INTEGER NOT NULL,
    mediaId TEXT,
    sourceType TEXT NOT NULL DEFAULT 'vision',
    tier TEXT NOT NULL DEFAULT 'working',
    changeType TEXT NOT NULL DEFAULT 'new',
    sceneSummary TEXT NOT NULL,
    recordJson TEXT NOT NULL,
    relevanceScore REAL NOT NULL DEFAULT 0.0,
    relevanceReason TEXT,
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expiresAt TEXT,
    FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (personalityId) REFERENCES personalities(id) ON DELETE CASCADE,
    FOREIGN KEY (mediaId) REFERENCES vision_media(id) ON DELETE SET NULL
  )
`);

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_vision_media_owner
  ON vision_media (userId, personalityId, createdAt DESC)
`);

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_vision_observation_records_owner
  ON vision_observation_records (userId, personalityId, createdAt DESC)
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS visual_identity_samples (
    id INTEGER PRIMARY KEY,
    userId INTEGER NOT NULL,
    profileType TEXT NOT NULL DEFAULT 'self',
    descriptorJson TEXT NOT NULL,
    imagePath TEXT NOT NULL,
    consentAt TEXT NOT NULL,
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
  )
`);

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_visual_identity_samples_owner
  ON visual_identity_samples (userId, profileType, createdAt DESC)
`);

// ---------------------------------------------------------------------------
// Persona Preference Memory — what each persona loves, hates, finds exciting
// or annoying. These persist across conversations and actively influence mood.
// prefType: 'loves'|'likes'|'excites'|'hates'|'dislikes'|'annoys'|'offends'|'bores'
// source:   'learned' (extracted from dialogue) | 'explicit' (manually set)
// ---------------------------------------------------------------------------
db.exec(`
  CREATE TABLE IF NOT EXISTS persona_preferences (
    id INTEGER PRIMARY KEY,
    personalityId INTEGER NOT NULL,
    prefType TEXT NOT NULL DEFAULT 'likes',
    content TEXT NOT NULL,
    importance INTEGER NOT NULL DEFAULT 7,
    source TEXT NOT NULL DEFAULT 'learned',
    scopeType TEXT NOT NULL DEFAULT 'legacy_unscoped',
    scopeUserId INTEGER,
    triggerCount INTEGER NOT NULL DEFAULT 0,
    lastTriggeredAt TEXT NOT NULL DEFAULT '',
    updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (personalityId) REFERENCES personalities(id)
  )
`);

ensureColumn("persona_preferences", "triggerCount", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("persona_preferences", "lastTriggeredAt", "TEXT NOT NULL DEFAULT ''");
ensureColumn("persona_preferences", "updatedAt", "TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP");
ensureColumn("persona_preferences", "scopeType", "TEXT NOT NULL DEFAULT 'legacy_unscoped'");
ensureColumn("persona_preferences", "scopeUserId", "INTEGER");

db.prepare(`
  UPDATE persona_preferences
  SET scopeType = 'persona_global', scopeUserId = NULL
  WHERE scopeType = 'legacy_unscoped' AND LOWER(source) = 'explicit'
`).run();

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_persona_preferences_personality_id
  ON persona_preferences (personalityId, importance DESC, id DESC)
`);
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_persona_preferences_scope
  ON persona_preferences (personalityId, scopeType, scopeUserId, importance DESC, id DESC)
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS persona_shift_audits (
    id INTEGER PRIMARY KEY,
    personalityId INTEGER,
    ownerId INTEGER,
    action TEXT NOT NULL,
    magnitude TEXT NOT NULL DEFAULT '',
    shifts TEXT NOT NULL DEFAULT '[]',
    sentence TEXT NOT NULL DEFAULT '',
    beforeJson TEXT NOT NULL DEFAULT '[]',
    afterJson TEXT NOT NULL DEFAULT '[]',
    confirmedAt TEXT NOT NULL
  )
`);

// Per-user emotional state. The personalities.moodState and emotionDrift
// columns stay the anonymous fallback. Safe on existing databases: the table
// is created only when missing, and later columns are added with ensureColumn.
db.exec(`
  CREATE TABLE IF NOT EXISTS personality_user_mood (
    personalityId INTEGER NOT NULL,
    userId INTEGER NOT NULL,
    moodState TEXT NOT NULL DEFAULT '{}',
    moodHistory TEXT NOT NULL DEFAULT '[]',
    emotionDrift TEXT NOT NULL DEFAULT '{}',
    updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (personalityId, userId),
    FOREIGN KEY (personalityId) REFERENCES personalities(id),
    FOREIGN KEY (userId) REFERENCES users(id)
  )
`);

ensureColumn("personality_user_mood", "moodState", "TEXT NOT NULL DEFAULT '{}'");
ensureColumn("personality_user_mood", "moodHistory", "TEXT NOT NULL DEFAULT '[]'");
ensureColumn("personality_user_mood", "emotionDrift", "TEXT NOT NULL DEFAULT '{}'");
ensureColumn("personality_user_mood", "updatedAt", "TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP");

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_personality_user_mood_user
  ON personality_user_mood (userId, updatedAt DESC)
`);

// Per-turn audit of personality memories actually selected for prompt context.
// Store IDs and relevance scores rather than duplicating memory contents.
db.exec(`
  CREATE TABLE IF NOT EXISTS personality_memory_retrieval_audits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    personalityId INTEGER NOT NULL,
    userId INTEGER,
    turnId TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'internal_chat',
    queryText TEXT NOT NULL DEFAULT '',
    selectedCount INTEGER NOT NULL DEFAULT 0,
    selectedMemoriesJson TEXT NOT NULL DEFAULT '[]',
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`);

ensureColumn("personality_memory_retrieval_audits", "selectedCount", "INTEGER NOT NULL DEFAULT 0");

ensureColumn("personality_memory_retrieval_audits", "selectedCount", "INTEGER NOT NULL DEFAULT 0");

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_personality_memory_retrieval_audits_scope
  ON personality_memory_retrieval_audits (personalityId, userId, createdAt DESC)
`);

// User model beside memory. Stores preferences, topics, interaction patterns,
// and time signals for the user. It is not a character mood record.
db.exec(`
  CREATE TABLE IF NOT EXISTS user_context_models (
    personalityId INTEGER NOT NULL,
    scopeKey TEXT NOT NULL,
    preferences TEXT NOT NULL DEFAULT '[]',
    topics TEXT NOT NULL DEFAULT '[]',
    patterns TEXT NOT NULL DEFAULT '{}',
    timeSignals TEXT NOT NULL DEFAULT '{}',
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (personalityId, scopeKey),
    FOREIGN KEY (personalityId) REFERENCES personalities(id)
  )
`);

ensureColumn("user_context_models", "preferences", "TEXT NOT NULL DEFAULT '[]'");
ensureColumn("user_context_models", "topics", "TEXT NOT NULL DEFAULT '[]'");
ensureColumn("user_context_models", "patterns", "TEXT NOT NULL DEFAULT '{}'");
ensureColumn("user_context_models", "timeSignals", "TEXT NOT NULL DEFAULT '{}'");
ensureColumn("user_context_models", "createdAt", "TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP");
ensureColumn("user_context_models", "updatedAt", "TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP");

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_user_context_models_scope
  ON user_context_models (scopeKey, updatedAt DESC)
`);

// ---------------------------------------------------------------------------
// Extended user memory types for emotional preferences:
// 'user_likes' | 'user_dislikes' | 'user_trigger_positive' | 'user_trigger_negative'
// are stored in the existing user_memory table — no schema change needed.
// ---------------------------------------------------------------------------

// Durable post-response learning queue. Jobs are leased, retried, and recovered after restart.
db.exec(`
  CREATE TABLE IF NOT EXISTS post_turn_learning_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    idempotencyKey TEXT NOT NULL UNIQUE,
    taskType TEXT NOT NULL CHECK (taskType IN ('personality_memory', 'persona_preferences')),
    payload TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    maxAttempts INTEGER NOT NULL DEFAULT 4,
    availableAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    lockedAt TEXT,
    lastError TEXT NOT NULL DEFAULT '',
    createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`);

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_post_turn_learning_jobs_ready
  ON post_turn_learning_jobs (status, availableAt, createdAt)
`);

export default db;
