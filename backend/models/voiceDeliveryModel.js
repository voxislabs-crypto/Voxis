import db from "../db/db.js";

export function createVoiceDeliveryStore(database) {
  const get = database.prepare("SELECT * FROM voice_delivery_turns WHERE turnId = ? AND ownerId IS ?");
  const insertTurn = database.prepare(`
    INSERT INTO voice_delivery_turns (turnId, ownerId, personalityId, userMessageId, prepared)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insertMessage = database.prepare(`
    INSERT INTO chat_messages (personalityId, role, content, userId, mode, deliveryStatus)
    VALUES (?, ?, ?, ?, '', ?)
  `);
  const updateMessage = database.prepare("UPDATE chat_messages SET content = ?, deliveryStatus = ? WHERE id = ?");
  const updateTurn = database.prepare(`
    UPDATE voice_delivery_turns
    SET segments = ?, acknowledged = ?, generationFinished = ?, userMessageId = ?, assistantMessageId = ?, prepared = ?
    WHERE turnId = ? AND ownerId IS ?
  `);
  const expireTurns = database.prepare("DELETE FROM voice_delivery_turns WHERE createdAt < datetime('now', '-7 days')");

  function save(row, segments, acknowledged, generationFinished) {
    let assistantMessageId = row.assistantMessageId;
    let userMessageId = row.userMessageId;
    let prepared = row.prepared;
    const complete = generationFinished === 1 && acknowledged === segments.length && acknowledged > 0;
    const spoken = segments.slice(0, acknowledged).join(" ");
    const content = complete ? spoken : `[Partial] ${spoken}`;
    if (spoken) {
      if (!userMessageId) {
        const context = JSON.parse(prepared);
        userMessageId = Number(insertMessage.run(
          row.personalityId, "user", context.queryText, row.ownerId, "",
        ).lastInsertRowid);
      }
      if (assistantMessageId) {
        const result = updateMessage.run(content, complete ? "complete" : "partial", assistantMessageId);
        if (result.changes !== 1) throw new Error("Voice delivery history message is missing.");
      } else {
        assistantMessageId = Number(insertMessage.run(
          row.personalityId, "assistant", content, row.ownerId, complete ? "complete" : "partial",
        ).lastInsertRowid);
      }
    }
    const completed = complete && prepared ? JSON.parse(prepared) : null;
    if (complete) prepared = "";
    updateTurn.run(JSON.stringify(complete ? [] : segments), acknowledged, generationFinished, userMessageId, assistantMessageId, prepared, row.turnId, row.ownerId);
    return completed ? { prepared: completed, text: spoken, userMessageId, assistantMessageId } : null;
  }

  return {
    start: database.transaction(({ turnId, ownerId, prepared }) => {
      expireTurns.run();
      const saved = {
        personality: prepared.personality,
        personalityId: prepared.personalityId,
        queryText: prepared.queryText,
        memoryFacts: prepared.memoryFacts,
        moodUserId: prepared.moodUserId,
        advanceMood: prepared.advanceMood,
        visionFramesAttached: prepared.visionFramesAttached,
      };
      insertTurn.run(turnId, ownerId, prepared.personalityId, 0, JSON.stringify(saved));
    }),
    addSegment: database.transaction(({ turnId, ownerId, index, text }) => {
      const row = get.get(turnId, ownerId);
      if (!row) throw new Error("Voice delivery turn not found.");
      const segments = JSON.parse(row.segments);
      if (row.generationFinished || index !== segments.length || typeof text !== "string" || !text.trim()) {
        throw new Error("Invalid voice delivery segment.");
      }
      segments.push(text);
      save(row, segments, row.acknowledged, row.generationFinished);
    }),
    generationComplete: database.transaction(({ turnId, ownerId }) => {
      const row = get.get(turnId, ownerId);
      if (!row) throw new Error("Voice delivery turn not found.");
      if (row.generationFinished) return null;
      return save(row, JSON.parse(row.segments), row.acknowledged, 1);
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
