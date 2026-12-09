import db from "../db/db.js";
import { transitionCanonicalTurn } from "../types/canonicalTurnContract.js";

const TERMINAL_STATES = new Set(["completed", "cancelled", "failed", "aborted"]);

export function createCanonicalTurnStore(database = db) {
  const selectTurn = database.prepare("SELECT * FROM canonical_turns WHERE turnId = ?");
  const insertTurn = database.prepare(`
    INSERT INTO canonical_turns (
      turnId, ownerId, personalityId, channel, lifecycle, deliveryLifecycle,
      acceptedAt, preparedAt, snapshot
    ) VALUES (?, ?, ?, ?, 'accepted', 'pending', ?, ?, ?)
  `);
  const updateTurn = database.prepare(`
    UPDATE canonical_turns
    SET lifecycle = ?, deliveryLifecycle = COALESCE(?, deliveryLifecycle),
        acceptedAt = ?, preparedAt = ?, generatingAt = ?, terminalAt = ?,
        snapshot = ?, terminalReason = ?, updatedAt = ?
    WHERE turnId = ? AND ownerId IS ?
  `);
  const insertEvent = database.prepare(`
    INSERT INTO canonical_turn_events (turnId, fromState, toState, occurredAt, detail)
    VALUES (?, ?, ?, ?, ?)
  `);

  const createTransaction = database.transaction(({
    turnId, ownerId = null, personalityId, channel, snapshot = null,
    acceptedAt = new Date().toISOString(), preparedAt = null,
  }) => {
    const existing = selectTurn.get(turnId);
    if (existing) {
      const sameOwner = existing.ownerId === ownerId || (existing.ownerId == null && ownerId == null);
      if (!sameOwner || Number(existing.personalityId) !== Number(personalityId) || existing.channel !== channel) {
        const error = new Error("Canonical turn id is already owned by another identity or channel.");
        error.statusCode = 409;
        throw error;
      }
      return { created: false, turn: existing };
    }
    insertTurn.run(
      turnId, ownerId, personalityId, channel, acceptedAt, preparedAt,
      JSON.stringify(snapshot && typeof snapshot === "object" ? snapshot : {}),
    );
    insertEvent.run(turnId, null, "accepted", acceptedAt, "turn accepted");
    return { created: true, turn: selectTurn.get(turnId) };
  });

  const transitionTransaction = database.transaction(({
    turnId, ownerId = null, nextState, now = new Date().toISOString(),
    snapshot = undefined, deliveryLifecycle = null, reason = "",
  }) => {
    const row = selectTurn.get(turnId);
    if (!row || !(row.ownerId === ownerId || (row.ownerId == null && ownerId == null))) {
      return { ok: false, statusCode: 404, error: "Canonical turn not found." };
    }
    if (row.lifecycle === nextState) {
      if (snapshot !== undefined) {
        const serializedSnapshot = JSON.stringify(snapshot && typeof snapshot === "object" ? snapshot : {});
        database.prepare("UPDATE canonical_turns SET snapshot = ?, updatedAt = ? WHERE turnId = ? AND ownerId IS ?")
          .run(serializedSnapshot, now, turnId, ownerId);
      }
      return { ok: true, changed: false, turn: selectTurn.get(turnId) };
    }
    const priorSnapshot = (() => {
      try { return JSON.parse(row.snapshot || "{}"); } catch { return {}; }
    })();
    const turnEnvelope = {
      ...priorSnapshot,
      turn: {
        ...(priorSnapshot.turn || {}),
        turnId,
        lifecycle: row.lifecycle,
        timestamps: {
          acceptedAt: row.acceptedAt,
          preparedAt: row.preparedAt,
          generatingAt: row.generatingAt,
          terminalAt: row.terminalAt,
          ...(priorSnapshot.turn?.timestamps || {}),
        },
      },
    };
    let transitioned;
    try {
      transitioned = transitionCanonicalTurn(turnEnvelope, nextState, {
        now,
        ...(nextState === "generating" ? { generatingAt: now } : {}),
        ...(TERMINAL_STATES.has(nextState) ? { terminalAt: now } : {}),
      });
    } catch (error) {
      return { ok: false, statusCode: 409, error: error.message };
    }
    const serializedSnapshot = snapshot === undefined
      ? JSON.stringify(transitioned)
      : JSON.stringify({ ...snapshot, turn: transitioned.turn });
    updateTurn.run(
      nextState,
      deliveryLifecycle,
      row.acceptedAt || now,
      row.preparedAt || transitioned.turn.timestamps?.preparedAt || null,
      nextState === "generating" ? now : row.generatingAt,
      TERMINAL_STATES.has(nextState) ? now : row.terminalAt,
      serializedSnapshot,
      String(reason || "").slice(0, 500),
      now,
      turnId,
      ownerId,
    );
    insertEvent.run(turnId, row.lifecycle, nextState, now, String(reason || "").slice(0, 500));
    return { ok: true, changed: true, turn: selectTurn.get(turnId) };
  });

  return {
    create: createTransaction,
    transition: transitionTransaction,
    get(turnId, ownerId = undefined) {
      const row = selectTurn.get(turnId);
      if (!row) return null;
      if (ownerId !== undefined && !(row.ownerId === ownerId || (row.ownerId == null && ownerId == null))) {
        return null;
      }
      let snapshot = {};
      try { snapshot = JSON.parse(row.snapshot || "{}"); } catch { /* keep empty snapshot */ }
      return { ...row, snapshot };
    },
    events(turnId, ownerId = undefined) {
      const turn = this.get(turnId, ownerId);
      if (!turn) return [];
      return database.prepare(
        "SELECT fromState, toState, occurredAt, detail FROM canonical_turn_events WHERE turnId = ? ORDER BY id ASC",
      ).all(turnId);
    },
  };
}

export const canonicalTurnStore = createCanonicalTurnStore(db);
