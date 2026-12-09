import db from "../db/db.js";
import { createCanonicalTurnStore } from "./canonicalTurnModel.js";

export function createVoiceDeliveryStore(database) {
  const canonicalTurns = createCanonicalTurnStore(database);
  const get = database.prepare("SELECT * FROM voice_delivery_turns WHERE turnId = ? AND ownerId IS ?");
  const getByTurnId = database.prepare("SELECT turnId, ownerId FROM voice_delivery_turns WHERE turnId = ?");
  const insertTurn = database.prepare(`
    INSERT INTO voice_delivery_turns (turnId, ownerId, personalityId, userMessageId, prepared)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insertMessage = database.prepare(`
    INSERT INTO chat_messages (personalityId, role, content, userId, mode, deliveryStatus)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const updateMessage = database.prepare("UPDATE chat_messages SET content = ?, deliveryStatus = ? WHERE id = ?");
  const updateTurn = database.prepare(`
    UPDATE voice_delivery_turns
    SET segments = ?, acknowledged = ?, generationFinished = ?, userMessageId = ?, assistantMessageId = ?, prepared = ?, turnStatus = ?, generatedText = ?
    WHERE turnId = ? AND ownerId IS ?
  `);
  const updateGeneratedText = database.prepare(`
    UPDATE voice_delivery_turns SET generatedText = ? WHERE turnId = ? AND ownerId IS ?
  `);
  const updateStatus = database.prepare(`
    UPDATE voice_delivery_turns SET turnStatus = ?
    WHERE turnId = ? AND ownerId IS ? AND turnStatus != 'completed'
  `);
  const expireTurns = database.prepare("DELETE FROM voice_delivery_turns WHERE createdAt < datetime('now', '-7 days')");
  const terminalStatuses = new Set(["interrupted", "cancelled", "aborted", "failed"]);

  function summarizeTerminalReason({ status, reason, stage }) {
    const detail = String(reason || status || "failed")
      .replace(/[\r\n\t]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
      .replace(/\b(?:sk|nvapi|xai|or-v1)-[A-Za-z0-9_-]{8,}\b/gi, "[redacted-key]");
    const prefix = String(stage || "").trim();
    return `${prefix ? `${prefix}: ` : ""}${detail || status || "failed"}`.slice(0, 500);
  }

  function save(row, segments, acknowledged, generationFinished, requestedStatus = null, generatedText = null) {
    let assistantMessageId = row.assistantMessageId;
    let userMessageId = row.userMessageId;
    let prepared = row.prepared;
    const complete = !terminalStatuses.has(row.turnStatus)
      && generationFinished === 1
      && acknowledged === segments.length
      && acknowledged > 0;
    const turnStatus = terminalStatuses.has(row.turnStatus)
      ? row.turnStatus
      : requestedStatus || (complete
        ? "completed"
        : acknowledged > 0
          ? "partially_delivered"
          : generationFinished
            ? "generated"
            : segments.length > 0 ? "delivery_queued" : "accepted");
        const savedGeneratedText = generatedText == null ? row.generatedText : String(generatedText);
    const spoken = segments.slice(0, acknowledged).join(" ");
    const content = complete ? spoken : `[Partial] ${spoken}`;
    if (spoken) {
      if (!userMessageId) {
        const context = JSON.parse(prepared);
        userMessageId = Number(insertMessage.run(
          row.personalityId, "user", context.queryText, row.ownerId, context.mode || "", "accepted",
        ).lastInsertRowid);
      }
      if (assistantMessageId) {
        const result = updateMessage.run(content, complete ? "complete" : "partial", assistantMessageId);
        if (result.changes !== 1) throw new Error("Voice delivery history message is missing.");
      } else {
        const context = prepared ? JSON.parse(prepared) : {};
        assistantMessageId = Number(insertMessage.run(
          row.personalityId,
          "assistant",
          content,
          row.ownerId,
          context.mode || "",
          complete ? "complete" : "partial",
        ).lastInsertRowid);
      }
    }
    const completed = complete && prepared ? JSON.parse(prepared) : null;
    if (complete) prepared = "";
    updateTurn.run(
      JSON.stringify(complete ? [] : segments),
      acknowledged,
      generationFinished,
      userMessageId,
      assistantMessageId,
      prepared,
      turnStatus,
      savedGeneratedText,
      row.turnId,
      row.ownerId,
    );
    if (complete) {
      const terminal = canonicalTurns.transition({
        turnId: row.turnId,
        ownerId: row.ownerId,
        nextState: "completed",
        deliveryLifecycle: "completed",
      });
      if (!terminal.ok) throw new Error(terminal.error || "Could not complete canonical voice turn.");
    }
    return completed ? { prepared: completed, text: spoken, userMessageId, assistantMessageId } : null;
  }

  return {
    start: database.transaction(({ turnId, ownerId, prepared }) => {
      expireTurns.run();
      const existing = getByTurnId.get(turnId);
      if (existing) {
        if (existing.ownerId === ownerId || (existing.ownerId == null && ownerId == null)) return false;
        const error = new Error("Voice turn id is already owned by another user.");
        error.statusCode = 409;
        throw error;
      }
      const canonical = canonicalTurns.create({
        turnId,
        ownerId,
        personalityId: prepared.personalityId,
        channel: "voice",
        acceptedAt: prepared.sourceOccurredAt || new Date().toISOString(),
        preparedAt: new Date().toISOString(),
        snapshot: prepared.canonicalTurn || null,
      });
      if (!canonical.created) {
        const snapshotUpdate = canonicalTurns.transition({
          turnId,
          ownerId,
          nextState: "accepted",
          snapshot: prepared.canonicalTurn || null,
        });
        if (!snapshotUpdate.ok) throw new Error(snapshotUpdate.error || "Canonical voice turn is not reusable.");
      }
      const saved = {
        personality: prepared.personality,
        personalityId: prepared.personalityId,
        queryText: prepared.queryText,
        sourceOccurredAt: prepared.sourceOccurredAt || null,
        memoryFacts: prepared.memoryFacts,
        moodUserId: prepared.moodUserId,
        advanceMood: prepared.advanceMood,
        visionFramesAttached: prepared.visionFramesAttached,
        canonicalTurn: {
          turn: {
            turnId: prepared.canonicalTurn?.turn?.turnId || prepared.turnId || turnId,
          },
        },
        moodState: prepared.moodState || prepared.canonicalTurn?.context?.affect?.mood || null,
        affectSnapshot: prepared.moodState || prepared.canonicalTurn?.context?.affect?.mood || null,
        sourceTurnId: prepared.canonicalTurn?.turn?.turnId || prepared.turnId || turnId,
        mode: prepared.policy?.activeMode || "",
        transcriptStatus: "final",
      };
      const userMessageId = Number(insertMessage.run(
        prepared.personalityId,
        "user",
        prepared.queryText,
        ownerId,
        saved.mode,
        "accepted",
      ).lastInsertRowid);
      insertTurn.run(turnId, ownerId, prepared.personalityId, userMessageId, JSON.stringify(saved));
      const transition = canonicalTurns.transition({ turnId, ownerId, nextState: "generating" });
      if (!transition.ok) throw new Error(transition.error || "Could not start canonical voice turn.");
      return true;
    }),
    setStatus({ turnId, ownerId, status, reason = status, stage = null }) {
      if (!terminalStatuses.has(status)) return false;
      const changed = updateStatus.run(status, turnId, ownerId).changes === 1;
      if (changed) {
        const lifecycle = status === "interrupted" || status === "aborted"
          ? "aborted"
          : status === "cancelled" ? "cancelled" : "failed";
        canonicalTurns.transition({
          turnId,
          ownerId,
          nextState: lifecycle,
          deliveryLifecycle: status,
          reason: summarizeTerminalReason({ status, reason, stage }),
        });
      }
      return changed;
    },
    recordGeneratedText({ turnId, ownerId, text }) {
      if (typeof text !== "string") return false;
      return updateGeneratedText.run(text, turnId, ownerId).changes === 1;
    },
    hasTurn(turnId, ownerId) {
      return Boolean(getByTurnId.get(turnId));
    },
    addSegment: database.transaction(({ turnId, ownerId, index, text }) => {
      const row = get.get(turnId, ownerId);
      if (!row) throw new Error("Voice delivery turn not found.");
      const segments = JSON.parse(row.segments);
      if (row.generationFinished || index !== segments.length || typeof text !== "string" || !text.trim()) {
        throw new Error("Invalid voice delivery segment.");
      }
      segments.push(text);
      save(row, segments, row.acknowledged, row.generationFinished, "delivery_queued");
    }),
    generationComplete: database.transaction(({ turnId, ownerId, text }) => {
      const row = get.get(turnId, ownerId);
      if (!row) throw new Error("Voice delivery turn not found.");
      if (row.generationFinished) return null;
      return save(row, JSON.parse(row.segments), row.acknowledged, 1, null, text);
    }),
    acknowledge: database.transaction(({ turnId, ownerId, index }) => {
      const row = get.get(turnId, ownerId);
      if (!row) return { error: "Voice delivery turn not found.", status: 404 };
      const segments = JSON.parse(row.segments);
      if (!Number.isInteger(index) || index < 0 || index > row.acknowledged) {
        return { error: "Voice delivery segment is out of order.", status: 400 };
      }
      if (index < row.acknowledged) return { completed: null };
      if (index >= segments.length) return { error: "Voice delivery segment is out of order.", status: 400 };
      return { completed: save(row, segments, row.acknowledged + 1, row.generationFinished) };
    }),
  };
}

export const voiceDeliveryStore = createVoiceDeliveryStore(db);
