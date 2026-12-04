import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { createDeliveryObservationService } from "../services/deliveryObservationService.js";

function createDatabase() {
  const database = new Database(":memory:");
  database.exec(`
    CREATE TABLE chat_messages (
      id INTEGER PRIMARY KEY,
      personalityId INTEGER NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      userId INTEGER,
      deliveryStatus TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE voice_delivery_turns (
      turnId TEXT PRIMARY KEY,
      ownerId INTEGER,
      personalityId INTEGER NOT NULL,
      userMessageId INTEGER NOT NULL,
      assistantMessageId INTEGER,
      segments TEXT NOT NULL DEFAULT '[]',
      acknowledged INTEGER NOT NULL DEFAULT 0,
      generationFinished INTEGER NOT NULL DEFAULT 0,
      turnStatus TEXT NOT NULL DEFAULT 'accepted',
      generatedText TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  return database;
}

describe("read-only delivery observation", () => {
  it("observes a normal text turn with runtime and durable evidence", () => {
    const database = createDatabase();
    database.prepare(`
      INSERT INTO chat_messages (personalityId, role, content, userId, deliveryStatus)
      VALUES (7, 'assistant', 'Complete answer.', 3, 'complete')
    `).run();
    const observer = createDeliveryObservationService(database);

    const snapshot = observer.observeTextDelivery({
      turnId: "text-normal",
      chatMessageId: 1,
      runtimeEvent: { event: "done" },
    });

    expect(snapshot).toMatchObject({
      turnId: "text-normal",
      channel: "text",
      generation: { status: "completed" },
      delivery: { status: "not_observable" },
      acknowledgement: { status: "not_observable" },
      persistence: { status: "completed" },
    });
    expect(snapshot.observedAt).toBeTruthy();
    expect(snapshot.evidenceConsistency).toBe("consistent");
    expect(Object.isFrozen(snapshot)).toBe(true);
  });

  it("observes text partial delivery without claiming complete persistence", () => {
    const database = createDatabase();
    database.prepare(`
      INSERT INTO chat_messages (personalityId, role, content, userId, deliveryStatus)
      VALUES (7, 'assistant', '[Partial] Streamed prefix', 3, 'partial')
    `).run();
    const observer = createDeliveryObservationService(database);

    const snapshot = observer.observeTextDelivery({
      turnId: "text-partial",
      chatMessageId: 1,
      runtimeEvent: { event: "final" },
    });

    expect(snapshot.generation.status).toBe("completed");
    expect(snapshot.delivery.status).toBe("not_observable");
    expect(snapshot.persistence.status).toBe("partial");
  });

  it("classifies unknown text deliveryStatus and keeps text delivery not observable", () => {
    const database = createDatabase();
    database.prepare(`
      INSERT INTO chat_messages (personalityId, role, content, userId, deliveryStatus)
      VALUES (7, 'assistant', 'Unknown persistence.', 3, 'mystery')
    `).run();
    const observer = createDeliveryObservationService(database);

    const snapshot = observer.observeTextDelivery({
      turnId: "text-unknown-persistence",
      chatMessageId: 1,
      runtimeEvent: { event: "final" },
    });

    expect(snapshot.persistence.status).toBe("unknown");
    expect(snapshot.persistence.evidence.details.deliveryStatus).toBe("mystery");
    expect(snapshot.evidenceConsistency).toBe("incomplete");
    expect(snapshot.delivery.status).toBe("not_observable");
  });

  it("classifies cancelled text with partial persistence as consistent", () => {
    const database = createDatabase();
    database.prepare(`
      INSERT INTO chat_messages (personalityId, role, content, userId, deliveryStatus)
      VALUES (7, 'assistant', '[Partial] Streamed prefix', 3, 'partial')
    `).run();
    const observer = createDeliveryObservationService(database);

    const snapshot = observer.observeTextDelivery({
      turnId: "text-cancelled-partial",
      chatMessageId: 1,
      runtimeEvent: { event: "cancelled", reason: "interrupted" },
    });

    expect(snapshot.generation.status).toBe("cancelled");
    expect(snapshot.delivery.status).toBe("interrupted");
    expect(snapshot.persistence.status).toBe("partial");
    expect(snapshot.evidenceConsistency).toBe("consistent");
  });

  it("normalizes text error delivery while preserving the raw SSE event", () => {
    const database = createDatabase();
    const observer = createDeliveryObservationService(database);

    const snapshot = observer.observeTextDelivery({
      turnId: "text-error",
      runtimeEvent: { event: "error", reason: "provider unavailable" },
    });

    expect(snapshot.delivery.status).toBe("failed");
    expect(snapshot.generation.status).toBe("failed");
    expect(snapshot.generation.evidence.status).toBe("error");
  });

  it("distinguishes text interrupted and cancelled runtime evidence", () => {
    const database = createDatabase();
    const observer = createDeliveryObservationService(database);

    const interrupted = observer.observeTextDelivery({
      turnId: "text-interrupted",
      runtimeEvent: { event: "cancelled", reason: "interrupted" },
    });
    const cancelled = observer.observeTextDelivery({
      turnId: "text-cancelled",
      runtimeEvent: { event: "cancelled", reason: "client_disconnect" },
    });

    expect(interrupted).toMatchObject({
      generation: { status: "cancelled" },
      delivery: { status: "interrupted" },
    });
    expect(cancelled).toMatchObject({
      generation: { status: "cancelled" },
      delivery: { status: "cancelled" },
    });
  });

  it("observes partial/interrupted voice separately from persistence", () => {
    const database = createDatabase();
    database.prepare(`
      INSERT INTO chat_messages (personalityId, role, content, userId, deliveryStatus)
      VALUES (7, 'user', 'Hello', 3, 'accepted')
    `).run();
    database.prepare(`
      INSERT INTO chat_messages (personalityId, role, content, userId, deliveryStatus)
      VALUES (7, 'assistant', '[Partial] Heard.', 3, 'partial')
    `).run();
    database.prepare(`
      INSERT INTO voice_delivery_turns
        (turnId, ownerId, personalityId, userMessageId, assistantMessageId, segments, acknowledged, generationFinished, turnStatus, generatedText)
      VALUES ('voice-interrupted', 3, 7, 1, 2, '["Heard.","Not heard."]', 1, 1, 'interrupted', 'Heard. Not heard.')
    `).run();
    const observer = createDeliveryObservationService(database);

    const snapshot = observer.observeVoiceDelivery({
      turnId: "voice-interrupted",
      ownerId: 3,
      runtimeEvent: { event: "cancelled", reason: "interrupted" },
    });

    expect(snapshot).toMatchObject({
      channel: "voice",
      generation: { status: "completed" },
      delivery: { status: "interrupted" },
      acknowledgement: { status: "partial" },
      persistence: { status: "partial" },
    });
    expect(snapshot.evidence.runtime.status).toBe("cancelled");
    expect(snapshot.evidence.durable.status).toBe("available");
  });

  it("observes normal complete voice acknowledgement and persistence", () => {
    const database = createDatabase();
    database.prepare(`
      INSERT INTO chat_messages (personalityId, role, content, userId, deliveryStatus)
      VALUES (7, 'assistant', 'Complete answer.', 3, 'complete')
    `).run();
    database.prepare(`
      INSERT INTO voice_delivery_turns
        (turnId, ownerId, personalityId, userMessageId, assistantMessageId, segments, acknowledged, generationFinished, turnStatus, generatedText)
      VALUES ('voice-normal', 3, 7, 1, 1, '["Complete answer."]', 1, 1, 'completed', 'Complete answer.')
    `).run();
    const observer = createDeliveryObservationService(database);

    const snapshot = observer.observeVoiceDelivery({
      turnId: "voice-normal",
      ownerId: 3,
      runtimeEvent: { event: "turn_complete", text: "Complete answer." },
    });

    expect(snapshot).toMatchObject({
      generation: { status: "completed" },
      delivery: { status: "completed" },
      acknowledgement: { status: "completed" },
      persistence: { status: "completed" },
    });
  });

  it("observes cancelled voice without rolling back acknowledged content", () => {
    const database = createDatabase();
    database.prepare(`
      INSERT INTO chat_messages (personalityId, role, content, userId, deliveryStatus)
      VALUES (7, 'assistant', '[Partial] Heard.', 3, 'partial')
    `).run();
    database.prepare(`
      INSERT INTO voice_delivery_turns
        (turnId, ownerId, personalityId, userMessageId, assistantMessageId, segments, acknowledged, generationFinished, turnStatus, generatedText)
      VALUES ('voice-cancelled', 3, 7, 1, 1, '["Heard."]', 1, 1, 'cancelled', 'Heard.')
    `).run();
    const observer = createDeliveryObservationService(database);

    const snapshot = observer.observeVoiceDelivery({
      turnId: "voice-cancelled",
      ownerId: 3,
      runtimeEvent: { event: "cancelled", reason: "client_disconnect" },
    });

    expect(snapshot.delivery.status).toBe("cancelled");
    expect(snapshot.acknowledgement.status).toBe("completed");
    expect(snapshot.persistence.status).toBe("partial");
  });

  it("rejects zero-segment positive acknowledgement", () => {
    const database = createDatabase();
    database.prepare(`
      INSERT INTO voice_delivery_turns
        (turnId, ownerId, personalityId, userMessageId, segments, acknowledged, generationFinished, turnStatus)
      VALUES ('voice-zero-segments', 3, 7, 1, '[]', 1, 1, 'completed')
    `).run();
    const observer = createDeliveryObservationService(database);

    const snapshot = observer.observeVoiceDelivery({ turnId: "voice-zero-segments", ownerId: 3, runtimeEvent: { event: "turn_complete" } });

    expect(snapshot.acknowledgement.status).toBe("invalid");
  });

  it("rejects negative acknowledgement count", () => {
    const database = createDatabase();
    database.prepare(`
      INSERT INTO voice_delivery_turns
        (turnId, ownerId, personalityId, userMessageId, segments, acknowledged, generationFinished, turnStatus)
      VALUES ('voice-negative-ack', 3, 7, 1, '["Only one"]', -1, 1, 'completed')
    `).run();
    const observer = createDeliveryObservationService(database);

    const snapshot = observer.observeVoiceDelivery({ turnId: "voice-negative-ack", ownerId: 3, runtimeEvent: { event: "turn_complete" } });

    expect(snapshot.acknowledgement.status).toBe("invalid");
  });

  it("rejects acknowledgement count exceeding segment count", () => {
    const database = createDatabase();
    database.prepare(`
      INSERT INTO voice_delivery_turns
        (turnId, ownerId, personalityId, userMessageId, segments, acknowledged, generationFinished, turnStatus)
      VALUES ('voice-over-ack', 3, 7, 1, '["Only one"]', 2, 1, 'completed')
    `).run();
    const observer = createDeliveryObservationService(database);

    const snapshot = observer.observeVoiceDelivery({ turnId: "voice-over-ack", ownerId: 3, runtimeEvent: { event: "turn_complete" } });

    expect(snapshot.acknowledgement.status).toBe("invalid");
  });

  it("preserves malformed segment JSON as unavailable evidence", () => {
    const database = createDatabase();
    database.prepare(`
      INSERT INTO voice_delivery_turns
        (turnId, ownerId, personalityId, userMessageId, segments, acknowledged, generationFinished, turnStatus)
      VALUES ('voice-malformed', 3, 7, 1, '{bad json', 1, 1, 'completed')
    `).run();
    const observer = createDeliveryObservationService(database);

    const snapshot = observer.observeVoiceDelivery({ turnId: "voice-malformed", ownerId: 3, runtimeEvent: { event: "turn_complete" } });

    expect(snapshot.acknowledgement.status).toBe("unavailable");
    expect(snapshot.acknowledgement.evidence.details.segmentsMalformed).toBe(true);
    expect(snapshot.acknowledgement.evidence.details.segmentError).toBeTruthy();
    expect(snapshot.evidenceConsistency).toBe("unavailable");
  });

  it("maps inherited ledger property names to unknown", () => {
    const database = createDatabase();
    database.prepare(`
      INSERT INTO voice_delivery_turns
        (turnId, ownerId, personalityId, userMessageId, segments, acknowledged, generationFinished, turnStatus)
      VALUES ('voice-inherited-status', 3, 7, 1, '["Only one"]', 1, 1, 'constructor')
    `).run();
    const observer = createDeliveryObservationService(database);

    const snapshot = observer.observeVoiceDelivery({
      turnId: "voice-inherited-status",
      ownerId: 3,
      runtimeEvent: { event: "turn_complete" },
    });

    expect(snapshot.delivery.status).toBe("unknown");
    expect(snapshot.delivery.evidence.details.rawTurnStatus).toBe("constructor");
  });

  it("does not accept a matching non-assistant chat row as voice persistence", () => {
    const database = createDatabase();
    database.prepare(`
      INSERT INTO chat_messages (personalityId, role, content, userId, deliveryStatus)
      VALUES (7, 'user', 'Not assistant persistence.', 3, 'complete')
    `).run();
    database.prepare(`
      INSERT INTO voice_delivery_turns
        (turnId, ownerId, personalityId, userMessageId, assistantMessageId, segments, acknowledged, generationFinished, turnStatus)
      VALUES ('voice-user-row', 3, 7, 1, 1, '["Heard."]', 1, 1, 'completed')
    `).run();
    const observer = createDeliveryObservationService(database);

    const snapshot = observer.observeVoiceDelivery({
      turnId: "voice-user-row",
      ownerId: 3,
      runtimeEvent: { event: "turn_complete" },
    });

    expect(snapshot.persistence.status).toBe("unknown");
    expect(snapshot.persistence.evidence.status).toBe("missing");
  });

  it("maps unknown ledger status to unknown and preserves raw evidence", () => {
    const database = createDatabase();
    database.prepare(`
      INSERT INTO voice_delivery_turns
        (turnId, ownerId, personalityId, userMessageId, segments, acknowledged, generationFinished, turnStatus)
      VALUES ('voice-unknown-status', 3, 7, 1, '["Only one"]', 1, 1, 'mystery_status')
    `).run();
    const observer = createDeliveryObservationService(database);

    const snapshot = observer.observeVoiceDelivery({ turnId: "voice-unknown-status", ownerId: 3, runtimeEvent: { event: "turn_complete" } });

    expect(snapshot.delivery.status).toBe("unknown");
    expect(snapshot.delivery.evidence.details.rawTurnStatus).toBe("mystery_status");
    expect(snapshot.evidenceConsistency).toBe("incomplete");
  });

  it("detects conflicting runtime and durable voice terminal evidence", () => {
    const database = createDatabase();
    database.prepare(`
      INSERT INTO voice_delivery_turns
        (turnId, ownerId, personalityId, userMessageId, segments, acknowledged, generationFinished, turnStatus)
      VALUES ('voice-conflict', 3, 7, 1, '["Heard."]', 1, 1, 'completed')
    `).run();
    const observer = createDeliveryObservationService(database);

    const snapshot = observer.observeVoiceDelivery({ turnId: "voice-conflict", ownerId: 3, runtimeEvent: { event: "cancelled", reason: "interrupted" } });

    expect(snapshot.evidenceConsistency).toBe("conflicting");
  });

  it("returns indeterminate and missing evidence instead of guessing", () => {
    const database = createDatabase();
    const observer = createDeliveryObservationService(database);

    const text = observer.observeTextDelivery({ turnId: "text-missing", runtimeEvent: null });
    const voice = observer.observeVoiceDelivery({ turnId: "voice-missing", ownerId: 3, runtimeEvent: null });

    expect(text.generation.status).toBe("unknown");
    expect(text.delivery.status).toBe("unknown");
    expect(text.persistence.status).toBe("unknown");
    expect(voice.generation.status).toBe("unknown");
    expect(voice.delivery.status).toBe("unknown");
  });

  it("does not mutate chat or ledger records while observing", () => {
    const database = createDatabase();
    database.prepare(`
      INSERT INTO chat_messages (personalityId, role, content, userId, deliveryStatus)
      VALUES (7, 'assistant', '[Partial] Heard.', 3, 'partial')
    `).run();
    database.prepare(`
      INSERT INTO voice_delivery_turns
        (turnId, ownerId, personalityId, userMessageId, assistantMessageId, segments, acknowledged, generationFinished, turnStatus, generatedText)
      VALUES ('voice-readonly', 3, 7, 1, 1, '["Heard."]', 1, 1, 'partially_delivered', 'Heard.')
    `).run();
    const observer = createDeliveryObservationService(database);

    const chatBefore = database.prepare(`
      SELECT id, personalityId, role, content, userId, deliveryStatus, createdAt
      FROM chat_messages WHERE id = 1
    `).get();
    const ledgerBefore = database.prepare(`
      SELECT turnId, ownerId, personalityId, userMessageId, assistantMessageId,
             segments, acknowledged, generationFinished, turnStatus, generatedText, createdAt
      FROM voice_delivery_turns WHERE turnId = 'voice-readonly'
    `).get();

    observer.observeTextDelivery({ turnId: "text-readonly", chatMessageId: 1, runtimeEvent: { event: "final" } });
    observer.observeVoiceDelivery({ turnId: "voice-readonly", ownerId: 3, runtimeEvent: { event: "turn_complete" } });

    const chatAfter = database.prepare(`
      SELECT id, personalityId, role, content, userId, deliveryStatus, createdAt
      FROM chat_messages WHERE id = 1
    `).get();
    const ledgerAfter = database.prepare(`
      SELECT turnId, ownerId, personalityId, userMessageId, assistantMessageId,
             segments, acknowledged, generationFinished, turnStatus, generatedText, createdAt
      FROM voice_delivery_turns WHERE turnId = 'voice-readonly'
    `).get();

    expect(chatAfter).toEqual(chatBefore);
    expect(ledgerAfter).toEqual(ledgerBefore);
  });
});
