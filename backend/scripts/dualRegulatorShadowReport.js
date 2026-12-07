import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);

function columnNames(database, tableName) {
  const exists = database.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?",
  ).get(tableName);
  if (!exists) return [];
  return database.prepare(`PRAGMA table_info(${tableName})`).all().map((column) => column.name);
}

function countGroups(database, sql) {
  try {
    return database.prepare(sql).all();
  } catch {
    return [];
  }
}

export function buildShadowReport(database) {
  const decisionColumns = columnNames(database, "memory_decisions");
  const lines = ["Dual-regulator shadow report", "Memory content is omitted.", ""];
  if (!decisionColumns.length) {
    lines.push("memory_decisions is not present.");
    return lines.join("\n");
  }
  if (!decisionColumns.includes("personality_id")) {
    lines.push("memory_decisions.personality_id is not present. Schema has not been applied.");
    return lines.join("\n");
  }

  lines.push("Memory reviews");
  for (const row of countGroups(database, `
    SELECT personality_id, status, shadow, COUNT(*) AS reviews
    FROM memory_council_reviews
    GROUP BY personality_id, status, shadow
    ORDER BY personality_id, status
  `)) {
    lines.push(`personality ${row.personality_id ?? "none"} status ${row.status} shadow ${row.shadow} reviews ${row.reviews}`);
  }

  lines.push("", "Memory decisions");
  const decisions = database.prepare(`
    SELECT
      d.decision_id,
      d.personality_id AS decision_personality_id,
      r.personality_id AS review_personality_id,
      m.personalityId AS memory_personality_id,
      d.action,
      d.applied,
      d.rejection_reason,
      d.target_layer,
      d.confidence,
      r.status AS review_status,
      r.error AS review_error
    FROM memory_decisions d
    LEFT JOIN memory_council_reviews r ON r.review_id = d.review_id
    LEFT JOIN personality_memory m ON m.id = CAST(d.memory_id AS INTEGER)
    ORDER BY d.created_at ASC, d.decision_id ASC
  `).all();
  if (!decisions.length) lines.push("none");
  for (const row of decisions) {
    const mismatch = row.memory_personality_id != null
      && row.decision_personality_id != null
      && Number(row.memory_personality_id) !== Number(row.decision_personality_id);
    lines.push([
      `decision ${row.decision_id}`,
      `decisionPersonality ${row.decision_personality_id ?? "none"}`,
      `reviewPersonality ${row.review_personality_id ?? "none"}`,
      `memoryPersonality ${row.memory_personality_id ?? "none"}`,
      `action ${row.action}`,
      `applied ${row.applied}`,
      `rejection ${row.rejection_reason || "none"}`,
      `target ${row.target_layer || "none"}`,
      `confidence ${row.confidence ?? "none"}`,
      `review ${row.review_status || "none"}`,
      `error ${row.review_error || "none"}`,
      mismatch ? "ownership mismatch" : "ownership aligned",
    ].join(" | "));
  }

  lines.push("", "Influence records");
  for (const row of countGroups(database, `
    SELECT personality_id, status, COUNT(*) AS influences
    FROM cognitive_influence_records
    GROUP BY personality_id, status
    ORDER BY personality_id, status
  `)) {
    lines.push(`personality ${row.personality_id ?? "none"} status ${row.status} influences ${row.influences}`);
  }

  lines.push("", "Cognitive reviews");
  for (const row of countGroups(database, `
    SELECT personality_id, status, COALESCE(error, '') AS error, COUNT(*) AS reviews
    FROM cognitive_reviews
    GROUP BY personality_id, status, error
    ORDER BY personality_id, status
  `)) {
    lines.push(`personality ${row.personality_id ?? "none"} status ${row.status} error ${row.error || "none"} reviews ${row.reviews}`);
  }

  lines.push("", "This report does not approve any recommendation.");
  return lines.join("\n");
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

if (isDirectRun()) {
  const require = createRequire(path.join(path.dirname(__filename), "..", "package.json"));
  const Database = require("better-sqlite3");
  const databasePath = process.env.VOXIS_SQLITE_PATH
    ? path.resolve(process.env.VOXIS_SQLITE_PATH)
    : path.join(path.dirname(__filename), "..", "voxis.sqlite");
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  process.stdout.write(`${buildShadowReport(database)}\n`);
}
