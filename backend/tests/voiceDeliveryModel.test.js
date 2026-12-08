import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../db/db.js", async () => {
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE chat_messages (
      id INTEGER PRIMARY KEY, personalityId INTEGER, role TEXT, content TEXT,
      userId INTEGER, mode TEXT, deliveryStatus TEXT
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
};
const messages = () => db.prepare("SELECT role, content, deliveryStatus FROM chat_messages ORDER BY id").all();
const turnStatus = () => db.prepare("SELECT turnStatus, prepared, generatedText FROM voice_delivery_turns WHERE turnId = 'turn-1'").get();

beforeEach(() => {
  db.exec("DELETE FROM voice_delivery_turns; DELETE FROM chat_messages;");
  store.start({ ...delivery, prepared });
});

describe("voice delivery history", () => {
  it("retains canonical turn identity and the VAD snapshot through delivery persistence", () => {
    const persisted = JSON.parse(turnStatus().prepared);
    expect(persisted.canonicalTurn.turn.turnId).toBe("turn-1");
    expect(persisted.sourceTurnId).toBe("turn-1");
    expect(persisted.affectSnapshot).toMatchObject({ valence: 0.2, arousal: 0.3, dominance: 0.4 });
    expect(persisted.moodState).toMatchObject({ valence: 0.2, arousal: 0.3, dominance: 0.4 });
  });

  it("returns the retained turn identity and affect after acknowledged delivery completes", () => {
    store.addSegment({ ...delivery, index: 0, text: "Done." });
    store.acknowledge({ ...delivery, index: 0 });
    const completed = store.generationComplete({ ...delivery, text: "Done." });
    expect(completed.prepared.canonicalTurn.turn.turnId).toBe("turn-1");
    expect(completed.prepared.sourceTurnId).toBe("turn-1");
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

  it("keeps accepted input when generation is cancelled before any audio is acknowledged", () => {
    store.addSegment({ ...delivery, index: 0, text: "Not heard." });
    expect(messages()).toEqual([{ role: "user", content: "Hello", deliveryStatus: "accepted" }]);
    expect(store.setStatus({ ...delivery, status: "interrupted" })).toBe(true);
    expect(turnStatus().turnStatus).toBe("interrupted");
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
