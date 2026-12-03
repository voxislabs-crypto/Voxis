import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../db/db.js", async () => {
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE chat_messages (
      id INTEGER PRIMARY KEY, personalityId INTEGER, role TEXT, content TEXT,
      userId INTEGER, mode TEXT, deliveryStatus TEXT, createdAt TEXT,
      embedding TEXT
    )
  `);
  return { default: db };
});

vi.mock("../services/llmService.js", () => ({
  generateEmbedding: vi.fn(),
  getEmbeddingModelName: vi.fn(),
  isEmbeddingConfigured: vi.fn(() => false),
}));

const { default: db } = await import("../db/db.js");
const {
  getRecentChatMessagesForUser,
  getCanonicalChatHistory,
  getCanonicalChatHistoryCount,
  getChatHistoryScopes,
  searchRawChatHistory,
} = await import("../models/chatModel.js");

describe("voice history retrieval", () => {
  beforeEach(() => {
    db.exec("DELETE FROM chat_messages");
  });

  it("limits history to the persona and exact user, including anonymous calls", () => {
    const insert = db.prepare(`
      INSERT INTO chat_messages (personalityId, userId, role, content, deliveryStatus)
      VALUES (?, ?, 'assistant', ?, ?)
    `);
    insert.run(7, 1, "older", "complete");
    insert.run(7, 2, "other user", "complete");
    insert.run(8, 1, "other persona", "complete");
    insert.run(7, null, "anonymous", "complete");
    insert.run(7, 1, "[Partial] delivered", "partial");
    expect(getRecentChatMessagesForUser(7, 1, 10).map(({ content }) => content))
      .toEqual(["older", "[Partial] delivered"]);
    expect(getRecentChatMessagesForUser(7, 1, 1).map(({ content }) => content))
      .toEqual(["[Partial] delivered"]);
    expect(getRecentChatMessagesForUser(7, null, 10).map(({ content }) => content))
      .toEqual(["anonymous"]);
    expect(getCanonicalChatHistory(7, 1, 10).map(({ content }) => content))
      .toEqual(["older", "[Partial] delivered"]);
    expect(getCanonicalChatHistoryCount(7, 1)).toBe(2);
    expect(getCanonicalChatHistoryCount(7, 2)).toBe(1);
    expect(getCanonicalChatHistoryCount(7, null)).toBe(1);
    expect(getChatHistoryScopes(7)).toEqual([1, 2, null]);
  });

  it("isolates text history and raw recall between users and anonymous callers", async () => {
    const insert = db.prepare(`
      INSERT INTO chat_messages
        (personalityId, userId, role, content, deliveryStatus, embedding)
      VALUES (?, ?, 'user', ?, 'complete', ?)
    `);
    insert.run(7, 1, "User one private recall", '[1,0]');
    insert.run(7, 2, "User two private recall", '[0,1]');
    insert.run(7, null, "Anonymous private recall", '[0,0]');

    db.prepare(`
      INSERT INTO chat_messages
        (personalityId, userId, role, content, deliveryStatus, embedding)
      VALUES (?, ?, 'assistant', ?, 'complete', '')
    `).run(7, 1, "Assistant reply one");
    db.prepare(`
      INSERT INTO chat_messages
        (personalityId, userId, role, content, deliveryStatus, embedding)
      VALUES (?, ?, 'assistant', ?, 'complete', '')
    `).run(7, 2, "Assistant reply two");

    const userOne = await searchRawChatHistory(7, 1, "private recall", 10);
    const userTwo = await searchRawChatHistory(7, 2, "private recall", 10);
    const anonymous = await searchRawChatHistory(7, null, "private recall", 10);

    expect(userOne.map((turn) => turn.content)).toEqual(["User one private recall"]);
    expect(userOne[0].assistantReply).toBe("Assistant reply one");
    expect(userTwo.map((turn) => turn.content)).toEqual(["User two private recall"]);
    expect(userTwo[0].assistantReply).toBe("Assistant reply two");
    expect(anonymous.map((turn) => turn.content)).toEqual(["Anonymous private recall"]);
  });

  it("keeps mood, safety, and canonical counts persona-plus-user scoped", () => {
    const insert = db.prepare(`
      INSERT INTO chat_messages (personalityId, userId, role, content, deliveryStatus)
      VALUES (?, ?, ?, ?, 'complete')
    `);
    insert.run(7, 1, "user", "User one mood context");
    insert.run(7, 1, "assistant", "User one safety context");
    insert.run(7, 2, "user", "User two private mood context");

    expect(getRecentChatMessagesForUser(7, 1, 10).map(({ content }) => content))
      .toEqual(["User one mood context", "User one safety context"]);
    expect(getRecentChatMessagesForUser(7, 2, 10).map(({ content }) => content))
      .toEqual(["User two private mood context"]);
    expect(getCanonicalChatHistoryCount(7, 1)).toBe(2);
    expect(getCanonicalChatHistoryCount(7, 2)).toBe(1);
  });
});
