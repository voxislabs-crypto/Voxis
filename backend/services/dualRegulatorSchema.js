// Additive tables and columns for the dual-regulator design.
// Safe to run more than once. Does not drop or rewrite personality_memory rows.

export function applyDualRegulatorSchema(database) {
  ensureColumn(database, "personality_memory", "layer", "TEXT NOT NULL DEFAULT 'working'");
  ensureColumn(database, "personality_memory", "expiresAt", "TEXT");
  ensureColumn(database, "personality_memory", "sourceType", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(database, "personality_memory", "sourceRef", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(database, "personality_memory", "evidenceJson", "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(database, "personality_memory", "reviewJson", "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn(database, "personality_memory", "supersededBy", "TEXT");
  ensureColumn(database, "personality_memory", "tagsJson", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(database, "personality_memory", "metadataJson", "TEXT NOT NULL DEFAULT '{}'");

  database.exec(`
    CREATE TABLE IF NOT EXISTS memory_council_reviews (
      review_id TEXT PRIMARY KEY,
      personality_id INTEGER,
      created_at TEXT NOT NULL,
      rubric_version TEXT NOT NULL,
      candidate_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      input_digest TEXT,
      output_json TEXT,
      error TEXT,
      shadow INTEGER NOT NULL DEFAULT 1
    )
  `);

  database.exec(`
    CREATE TABLE IF NOT EXISTS memory_decisions (
      decision_id TEXT PRIMARY KEY,
      review_id TEXT NOT NULL,
      memory_id TEXT NOT NULL,
      personality_id INTEGER,
      action TEXT NOT NULL,
      target_layer TEXT,
      confidence REAL,
      scores_json TEXT,
      reason TEXT,
      applied INTEGER NOT NULL DEFAULT 0,
      rejection_reason TEXT,
      prior_json TEXT,
      created_at TEXT NOT NULL
    )
  `);
  ensureColumn(database, "memory_decisions", "personality_id", "INTEGER");

  database.exec(`
    CREATE TABLE IF NOT EXISTS cognitive_influence_records (
      influence_id TEXT PRIMARY KEY,
      review_id TEXT,
      personality_id INTEGER,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      adjustments_json TEXT NOT NULL,
      status TEXT NOT NULL,
      applied_at TEXT
    )
  `);

  database.exec(`
    CREATE TABLE IF NOT EXISTS cognitive_reviews (
      review_id TEXT PRIMARY KEY,
      personality_id INTEGER,
      created_at TEXT NOT NULL,
      input_digest TEXT,
      status TEXT NOT NULL,
      output_json TEXT,
      error TEXT
    )
  `);
}

function hasColumn(database, tableName, columnName) {
  const columns = database.prepare(`PRAGMA table_info(${tableName})`).all();
  return columns.some((column) => column.name === columnName);
}

function ensureColumn(database, tableName, columnName, definition) {
  if (!hasColumn(database, tableName, columnName)) {
    database.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
  }
}
