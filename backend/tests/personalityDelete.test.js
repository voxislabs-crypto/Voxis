/**
 * Deleting a persona must remove persona-scoped child rows first; with
 * PRAGMA foreign_keys=ON a bare `DELETE FROM personalities` would otherwise
 * throw `FOREIGN KEY constraint failed`. In-memory DB. Does not touch the repo db.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("better-sqlite3", async (importOriginal) => {
  const { default: Database } = await importOriginal();
  return { default: function InMemoryDatabase() { return new Database(":memory:"); } };
});

const db = (await import("../db/db.js")).default;
const { deletePersonality } = await import("../models/personalityModel.js");

const ID = 8809100;

function count(table, where = "", params = []) {
  return db.prepare(`SELECT COUNT(*) AS c FROM ${table}${where}`).get(...params).c;
}

describe("deletePersonality foreign keys", () => {
  beforeEach(() => {
    db.pragma("foreign_keys = ON");
    db.prepare(
      `INSERT INTO personalities (id, name, description, traits, quirks, mood, systemPrompt)
       VALUES (?, 'Delete Probe', 'probe', '[]', '[]', 'neutral', 'probe')`,
    ).run(ID);
    db.prepare(`INSERT OR IGNORE INTO users (id, displayName) VALUES (1, 'probe')`).run();

    const msg = db.prepare(
      `INSERT INTO chat_messages (personalityId, role, content, userId) VALUES (?, 'user', 'hi', 1)`,
    ).run(ID);
    db.prepare(
      `INSERT INTO personality_memory (personalityId, memoryType, content, importance) VALUES (?, 'note', 'fact', 5)`,
    ).run(ID);
    db.prepare(`INSERT INTO memory_keyword_index (keyword, memoryId, personalityId) VALUES ('fact', 1, ?)`).run(ID);
    db.prepare(`INSERT INTO persona_preferences (personalityId, prefType, content) VALUES (?, 'likes', 'tea')`).run(ID);
    db.prepare(`INSERT INTO personality_user_mood (personalityId, userId) VALUES (?, 1)`).run(ID);
    db.prepare(`INSERT INTO user_context_models (personalityId, scopeKey) VALUES (?, 'session')`).run(ID);
    db.exec(
      `CREATE TABLE IF NOT EXISTS chat_attachments (
         id INTEGER PRIMARY KEY,
         message_id INTEGER NOT NULL REFERENCES chat_messages(id),
         personality_id INTEGER NOT NULL REFERENCES personalities(id),
         filename TEXT NOT NULL,
         original_name TEXT NOT NULL,
         mime_type TEXT NOT NULL,
         size INTEGER NOT NULL,
         extracted_text TEXT,
         extracted_metadata TEXT NOT NULL DEFAULT '{}',
         created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
       )`,
    );
    db.prepare(
      `INSERT INTO chat_attachments (message_id, personality_id, filename, original_name, mime_type, size)
       VALUES (?, ?, 'a.txt', 'a.txt', 'text/plain', 1)`,
    ).run(Number(msg.lastInsertRowid), ID);
  });

  afterEach(() => {
    db.prepare(`DELETE FROM chat_attachments`).run();
    db.prepare(`DELETE FROM chat_messages WHERE personalityId = ?`).run(ID);
    db.prepare(`DELETE FROM personality_memory WHERE personalityId = ?`).run(ID);
    db.prepare(`DELETE FROM memory_keyword_index WHERE personalityId = ?`).run(ID);
    db.prepare(`DELETE FROM persona_preferences WHERE personalityId = ?`).run(ID);
    db.prepare(`DELETE FROM personality_user_mood WHERE personalityId = ?`).run(ID);
    db.prepare(`DELETE FROM user_context_models WHERE personalityId = ?`).run(ID);
    db.prepare(`DELETE FROM personalities WHERE id = ?`).run(ID);
  });

  it("removes every persona-scoped child row instead of throwing FOREIGN KEY constraint failed", () => {
    expect(count("personalities", " WHERE id = ?", [ID])).toBe(1);
    expect(count("chat_messages", " WHERE personalityId = ?", [ID])).toBe(1);
    expect(count("personality_memory", " WHERE personalityId = ?", [ID])).toBe(1);
    expect(count("persona_preferences", " WHERE personalityId = ?", [ID])).toBe(1);
    expect(count("personality_user_mood", " WHERE personalityId = ?", [ID])).toBe(1);
    expect(count("user_context_models", " WHERE personalityId = ?", [ID])).toBe(1);
    expect(count("chat_attachments", " WHERE personality_id = ?", [ID])).toBe(1);

    expect(() => deletePersonality(ID)).not.toThrow();

    expect(count("personalities", " WHERE id = ?", [ID])).toBe(0);
    expect(count("chat_messages", " WHERE personalityId = ?", [ID])).toBe(0);
    expect(count("personality_memory", " WHERE personalityId = ?", [ID])).toBe(0);
    expect(count("memory_keyword_index", " WHERE personalityId = ?", [ID])).toBe(0);
    expect(count("persona_preferences", " WHERE personalityId = ?", [ID])).toBe(0);
    expect(count("personality_user_mood", " WHERE personalityId = ?", [ID])).toBe(0);
    expect(count("user_context_models", " WHERE personalityId = ?", [ID])).toBe(0);
    expect(count("chat_attachments", " WHERE personality_id = ?", [ID])).toBe(0);
  });

  it("a bare personality delete without clearing children would violate the FK (control)", () => {
    expect(() => db.prepare(`DELETE FROM personalities WHERE id = ?`).run(ID)).toThrow(/FOREIGN KEY/);
  });
});
