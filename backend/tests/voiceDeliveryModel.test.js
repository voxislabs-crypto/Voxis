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
      prepared TEXT NOT NULL, createdAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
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
};
const messages = () => db.prepare("SELECT role, content, deliveryStatus FROM chat_messages ORDER BY id").all();

beforeEach(() => {
  db.exec("DELETE FROM voice_delivery_turns; DELETE FROM chat_messages;");
  store.start({ ...delivery, prepared });
});

describe("voice delivery history", () => {
  it("writes a complete reply only after all segments are acknowledged", () => {
    store.addSegment({ ...delivery, index: 0, text: "First sentence." });
    store.addSegment({ ...delivery, index: 1, text: "Second sentence." });
    expect(store.generationComplete({ ...delivery, text: "First sentence. Second sentence." })).toBeNull();
    expect(messages()).toEqual([]);
    expect(store.acknowledge({ ...delivery, index: 0 }).completed).toBeNull();
    expect(messages()[1]).toEqual({
      role: "assistant", content: "[Partial] First sentence.", deliveryStatus: "partial",
    });
    const result = store.acknowledge({ ...delivery, index: 1 });
    expect(result.completed.text).toBe("First sentence. Second sentence.");
    expect(messages()[1]).toEqual({
      role: "assistant", content: "First sentence. Second sentence.", deliveryStatus: "complete",
    });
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
    expect(messages()).toHaveLength(0);
    expect(store.acknowledge({ ...delivery, ownerId: 8, index: 0 }).status).toBe(404);
    expect(store.acknowledge({ ...delivery, index: 1 }).status).toBe(400);
  });

  it("completes when playback acknowledgements arrive before generation finishes", () => {
    store.addSegment({ ...delivery, index: 0, text: "Done." });
    store.acknowledge({ ...delivery, index: 0 });
    expect(store.generationComplete({ ...delivery, text: "Done." }).text).toBe("Done.");
    expect(messages()[1].deliveryStatus).toBe("complete");
  });
});
