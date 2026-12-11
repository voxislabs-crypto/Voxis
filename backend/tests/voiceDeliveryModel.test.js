import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../db/db.js", async () => {
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE chat_messages (
      id INTEGER PRIMARY KEY, personalityId INTEGER, role TEXT, content TEXT,
      userId INTEGER, mode TEXT, deliveryStatus TEXT
    );
    CREATE TABLE canonical_turns (
      turnId TEXT PRIMARY KEY, ownerId INTEGER, personalityId INTEGER NOT NULL,
      channel TEXT NOT NULL, lifecycle TEXT NOT NULL, deliveryLifecycle TEXT NOT NULL DEFAULT 'pending',
      createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, acceptedAt TEXT, preparedAt TEXT,
      generatingAt TEXT, terminalAt TEXT, snapshot TEXT NOT NULL DEFAULT '{}',
      terminalReason TEXT NOT NULL DEFAULT '', updatedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE canonical_turn_events (
      id INTEGER PRIMARY KEY, turnId TEXT NOT NULL, fromState TEXT, toState TEXT NOT NULL,
      occurredAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, detail TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE voice_delivery_turns (
      turnId TEXT PRIMARY KEY, ownerId INTEGER, personalityId INTEGER, userMessageId INTEGER,
      assistantMessageId INTEGER, segments TEXT NOT NULL DEFAULT '[]',
      acknowledged INTEGER NOT NULL DEFAULT 0, generationFinished INTEGER NOT NULL DEFAULT 0,
      prepared TEXT NOT NULL, turnStatus TEXT NOT NULL DEFAULT 'accepted', generatedText TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  return { default: db };
});

const { default: db } = await import("../db/db.js");
const { voiceDeliveryStore: store } = await import("../models/voiceDeliveryModel.js");

const delivery = { turnId: "turn-1", ownerId: 7 };
const prepared = {
  personality: { id: 1 }, personalityId: 1, queryText: "Hello",
  memoryFacts: [], moodUserId: 7, advanceMood: true,
  canonicalTurn: { turn: { turnId: "turn-1" } },
  moodState: { valence: 0.2, arousal: 0.3, dominance: 0.4, affectUpdatedAt: "2026-12-07T06:00:00.000Z" },
  sourceOccurredAt: "2026-12-07T06:00:00.000Z",
};
const messages = () => db.prepare("SELECT role, content, deliveryStatus FROM chat_messages ORDER BY id").all();
const turnStatus = () => db.prepare("SELECT turnStatus, prepared, generatedText FROM voice_delivery_turns WHERE turnId = 'turn-1'").get();

beforeEach(() => {
  db.exec("DELETE FROM canonical_turn_events; DELETE FROM canonical_turns; DELETE FROM voice_delivery_turns; DELETE FROM chat_messages;");
  store.start({ ...delivery, prepared });
});

describe("voice delivery history", () => {
  it("retains canonical turn identity and the VAD snapshot through delivery persistence", () => {
    const persisted = JSON.parse(turnStatus().prepared);
    expect(persisted.canonicalTurn.turn.turnId).toBe("turn-1");
    expect(persisted.sourceTurnId).toBe("turn-1");
    expect(persisted.sourceOccurredAt).toBe("2026-12-07T06:00:00.000Z");
    expect(persisted.affectSnapshot).toMatchObject({ valence: 0.2, arousal: 0.3, dominance: 0.4 });
    expect(persisted.moodState).toMatchObject({ valence: 0.2, arousal: 0.3, dominance: 0.4 });
    expect(db.prepare("SELECT lifecycle FROM canonical_turns WHERE turnId = 'turn-1'").get().lifecycle).toBe("generating");
  });

  it("returns the retained turn identity and affect after acknowledged delivery completes", () => {
    store.addSegment({ ...delivery, index: 0, text: "Done." });
    store.acknowledge({ ...delivery, index: 0 });
    const completed = store.generationComplete({ ...delivery, text: "Done." });
    expect(completed.prepared.canonicalTurn.turn.turnId).toBe("turn-1");
    expect(completed.prepared.sourceTurnId).toBe("turn-1");
    expect(completed.prepared.sourceOccurredAt).toBe("2026-12-07T06:00:00.000Z");
    expect(completed.prepared.affectSnapshot).toMatchObject({ valence: 0.2, arousal: 0.3, dominance: 0.4 });
    expect(completed.prepared.moodState).toMatchObject({ valence: 0.2, arousal: 0.3, dominance: 0.4 });
  });

  it("writes a complete reply only after all segments are acknowledged", () => {
    store.addSegment({ ...delivery, index: 0, text: "First sentence." });
    store.addSegment({ ...delivery, index: 1, text: "Second sentence." });
    expect(store.generationComplete({ ...delivery, text: "First sentence. Second sentence." })).toBeNull();
    expect(turnStatus().generatedText).toBe("First sentence. Second sentence.");
    expect(messages()).toEqual([{ role: "user", content: "Hello", deliveryStatus: "accepted" }]);
    expect(turnStatus().turnStatus).toBe("generated");
    expect(store.acknowledge({ ...delivery, index: 0 }).completed).toBeNull();
    expect(messages()[1]).toEqual({
      role: "assistant", content: "[Partial] First sentence.", deliveryStatus: "partial",
    });
    expect(turnStatus().turnStatus).toBe("partially_delivered");
    const result = store.acknowledge({ ...delivery, index: 1 });
    expect(result.completed.text).toBe("First sentence. Second sentence.");
    expect(messages()[1]).toEqual({
      role: "assistant", content: "First sentence. Second sentence.", deliveryStatus: "complete",
    });
    expect(turnStatus().turnStatus).toBe("completed");
    expect(db.prepare("SELECT lifecycle, deliveryLifecycle FROM canonical_turns WHERE turnId = 'turn-1'").get())
      .toEqual({ lifecycle: "completed", deliveryLifecycle: "completed" });
    expect(store.acknowledge({ ...delivery, index: 1 }).completed).toBeNull();
  });

  it("retains only acknowledged speech after playback is cut", () => {
    store.addSegment({ ...delivery, index: 0, text: "First." });
    store.addSegment({ ...delivery, index: 1, text: "Not heard." });
    store.acknowledge({ ...delivery, index: 0 });
    store.generationComplete({ ...delivery, text: "First. Not heard." });
    expect(messages()[1]).toEqual({
      role: "assistant", content: "[Partial] First.", deliveryStatus: "partial",
    });
  });

  it("does not write an assistant reply when nothing was acknowledged", () => {
    store.addSegment({ ...delivery, index: 0, text: "Not heard." });
    store.generationComplete({ ...delivery, text: "Not heard." });
    expect(messages()).toEqual([{ role: "user", content: "Hello", deliveryStatus: "accepted" }]);
    expect(store.acknowledge({ ...delivery, ownerId: 8, index: 0 }).status).toBe(404);
    expect(store.acknowledge({ ...delivery, index: 1 }).status).toBe(400);
  });

  it("completes when playback acknowledgements arrive before generation finishes", () => {
    store.addSegment({ ...delivery, index: 0, text: "Done." });
    store.acknowledge({ ...delivery, index: 0 });
    expect(store.generationComplete({ ...delivery, text: "Done." }).text).toBe("Done.");
    expect(messages()[1].deliveryStatus).toBe("complete");
  });

  it("terminalizes a generated reply when playback rejects it before any acknowledgement", () => {
    store.addSegment({ ...delivery, index: 0, text: "Not heard." });
    store.generationComplete({ ...delivery, text: "Not heard." });

    expect(db.prepare("SELECT lifecycle, deliveryLifecycle FROM canonical_turns WHERE turnId = 'turn-1'").get())
      .toEqual({ lifecycle: "generating", deliveryLifecycle: "pending" });
    expect(store.setStatus({
      ...delivery,
      status: "interrupted",
      stage: "playback",
      reason: "playback_queue_rejected",
    })).toBe(true);

    expect(turnStatus().turnStatus).toBe("interrupted");
    expect(db.prepare("SELECT lifecycle, deliveryLifecycle, terminalReason FROM canonical_turns WHERE turnId = 'turn-1'").get())
      .toEqual({
        lifecycle: "aborted",
        deliveryLifecycle: "interrupted",
        terminalReason: "playback: playback_queue_rejected",
      });
    expect(messages()).toEqual([{ role: "user", content: "Hello", deliveryStatus: "accepted" }]);
  });

  it("records a stage-labelled failure reason without exposing provider credentials", () => {
    expect(store.setStatus({
      ...delivery,
      status: "failed",
      stage: "tts",
      reason: "Provider rejected request with Bearer secret-token-value",
    })).toBe(true);

    const turn = db.prepare("SELECT lifecycle, terminalReason FROM canonical_turns WHERE turnId = 'turn-1'").get();
    const event = db.prepare("SELECT detail FROM canonical_turn_events WHERE turnId = 'turn-1' ORDER BY id DESC LIMIT 1").get();
    expect(turn.lifecycle).toBe("failed");
    expect(turn.terminalReason).toBe("tts: Provider rejected request with Bearer [redacted]");
    expect(event.detail).toBe(turn.terminalReason);
    expect(event.detail).not.toContain("secret-token-value");
  });

  it("keeps accepted input when generation is cancelled before any audio is acknowledged", () => {
    store.addSegment({ ...delivery, index: 0, text: "Not heard." });
    expect(messages()).toEqual([{ role: "user", content: "Hello", deliveryStatus: "accepted" }]);
    expect(store.setStatus({ ...delivery, status: "interrupted" })).toBe(true);
    expect(turnStatus().turnStatus).toBe("interrupted");
    expect(db.prepare("SELECT lifecycle, deliveryLifecycle FROM canonical_turns WHERE turnId = 'turn-1'").get())
      .toEqual({ lifecycle: "aborted", deliveryLifecycle: "interrupted" });
    expect(JSON.parse(turnStatus().prepared).transcriptStatus).toBe("final");
  });

  it("keeps generated assistant output separate from acknowledged conversation history", () => {
    store.recordGeneratedText({ ...delivery, text: "Generated but not played." });
    expect(turnStatus().generatedText).toBe("Generated but not played.");
    expect(messages()).toEqual([{ role: "user", content: "Hello", deliveryStatus: "accepted" }]);
  });

  it("treats a repeated turn id as an idempotent duplicate", () => {
    expect(store.start({ ...delivery, prepared })).toBe(false);
    expect(messages()).toHaveLength(1);
    expect(store.hasTurn(delivery.turnId, delivery.ownerId)).toBe(true);
  });

  it("rejects a turn id already owned by another user", () => {
    expect(() => store.start({ ...delivery, ownerId: 8, prepared }))
      .toThrow(expect.objectContaining({ statusCode: 409 }));
    expect(messages()).toHaveLength(1);
  });
});
