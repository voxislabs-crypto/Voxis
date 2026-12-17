import db from "../db/db.js";

const insertActivity = db.prepare(`
  INSERT INTO cognition_activity (
    activityId, executionId, cycleReason, personalityId, personalityName,
    scopeUserId, stage, subjectSummary, provider, model, endpointHost,
    status, startedAt, completedAt, durationMs, detailJson
  ) VALUES (
    @activityId, @executionId, @cycleReason, @personalityId, @personalityName,
    @scopeUserId, @stage, @subjectSummary, @provider, @model, @endpointHost,
    'running', @startedAt, NULL, 0, '{}'
  )
`);

const finishActivity = db.prepare(`
  UPDATE cognition_activity
  SET status = @status,
      completedAt = @completedAt,
      durationMs = @durationMs,
      detailJson = @detailJson
  WHERE activityId = @activityId
`);

const pruneActivity = db.prepare(`
  DELETE FROM cognition_activity
  WHERE julianday(startedAt) < julianday('now', '-30 days')
     OR activityId NOT IN (
       SELECT activityId FROM cognition_activity
       ORDER BY startedAt DESC, rowid DESC
       LIMIT 5000
     )
`);

export function beginCognitionActivity({
  activityId,
  executionId,
  cycleReason = "interval",
  personalityId,
  personalityName,
  scopeUserId = null,
  stage,
  subjectSummary = "",
  provider = "",
  model = "",
  endpointHost = "",
}) {
  const startedAt = new Date().toISOString();
  insertActivity.run({
    activityId,
    executionId,
    cycleReason,
    personalityId: Number(personalityId) || null,
    personalityName: String(personalityName || "Unknown"),
    scopeUserId: Number(scopeUserId) || null,
    stage: String(stage || "reflection"),
    subjectSummary: String(subjectSummary || "").slice(0, 240),
    provider: String(provider || ""),
    model: String(model || ""),
    endpointHost: String(endpointHost || ""),
    startedAt,
  });
  return Date.parse(startedAt);
}

export function finishCognitionActivity(activityId, {
  status = "completed",
  startedAtMs = Date.now(),
  detail = {},
} = {}) {
  finishActivity.run({
    activityId,
    status: ["completed", "failed", "skipped"].includes(status) ? status : "failed",
    completedAt: new Date().toISOString(),
    durationMs: Math.max(0, Date.now() - Number(startedAtMs || Date.now())),
    detailJson: JSON.stringify(detail && typeof detail === "object" ? detail : {}),
  });
  pruneActivity.run();
}

export function listCognitionActivity(limit = 60) {
  const safeLimit = Math.max(1, Math.min(150, Math.trunc(Number(limit) || 60)));
  return db.prepare(`
    SELECT activityId, executionId, cycleReason, personalityId, personalityName,
           scopeUserId, stage, subjectSummary, provider, model, endpointHost,
           status, startedAt, completedAt, durationMs, detailJson
    FROM cognition_activity
    ORDER BY startedAt DESC, rowid DESC
    LIMIT ?
  `).all(safeLimit).map((row) => {
    let detail = {};
    try { detail = JSON.parse(row.detailJson || "{}"); } catch { /* retain empty detail */ }
    return {
      activityId: row.activityId,
      executionId: row.executionId,
      cycleReason: row.cycleReason,
      personalityId: row.personalityId,
      personalityName: row.personalityName,
      scopeUserId: row.scopeUserId,
      stage: row.stage,
      subjectSummary: row.subjectSummary,
      provider: row.provider,
      model: row.model,
      endpointHost: row.endpointHost,
      status: row.status,
      startedAt: row.startedAt,
      completedAt: row.completedAt,
      durationMs: row.durationMs,
      detail,
    };
  });
}
