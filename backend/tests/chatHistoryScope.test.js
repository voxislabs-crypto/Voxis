import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../db/db.js", async () => {
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE chat_messages (
      id INTEGER PRIMARY KEY, personalityId INTEGER, role TEXT, content TEXT,
      userId INTEGER, mode TEXT, deliveryStatus TEXT, createdAt TEXT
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
const { getRecentChatMessagesForUser } = await import("../models/chatModel.js");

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
  });
});
