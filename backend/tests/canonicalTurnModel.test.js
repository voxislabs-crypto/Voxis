import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../db/db.js", async () => {
  const { default: Database } = await import("better-sqlite3");
  const db = new Database(":memory:");
  db.exec(`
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
  `);
  return { default: db };
});

const { default: db } = await import("../db/db.js");
const { createCanonicalTurnStore } = await import("../models/canonicalTurnModel.js");
const store = createCanonicalTurnStore(db);

beforeEach(() => {
  db.exec("DELETE FROM canonical_turn_events; DELETE FROM canonical_turns;");
});

describe("canonical turn persistence", () => {
  it("persists accepted, generating, and completed transitions with an ordered event trail", () => {
    const created = store.create({
      turnId: "turn-text-1",
      ownerId: 7,
      personalityId: 42,
      channel: "text",
      snapshot: { turn: { turnId: "turn-text-1", lifecycle: "accepted" }, identity: { ownerId: 7 } },
      acceptedAt: "2026-12-08T20:00:00.000Z",
      preparedAt: "2026-12-08T20:00:01.000Z",
    });
    expect(created.created).toBe(true);
    expect(created.turn.lifecycle).toBe("accepted");

    expect(store.transition({ turnId: "turn-text-1", ownerId: 7, nextState: "generating" }).ok).toBe(true);
    expect(store.transition({
      turnId: "turn-text-1",
      ownerId: 7,
      nextState: "completed",
      deliveryLifecycle: "completed",
    }).ok).toBe(true);

    const saved = store.get("turn-text-1", 7);
    expect(saved).toMatchObject({
      lifecycle: "completed",
      channel: "text",
      deliveryLifecycle: "completed",
      ownerId: 7,
      personalityId: 42,
    });
    expect(saved.snapshot.identity.ownerId).toBe(7);
    expect(store.events("turn-text-1", 7).map((event) => event.toState))
      .toEqual(["accepted", "generating", "completed"]);
  });

  it("rejects cross-owner access and invalid lifecycle transitions", () => {
    store.create({ turnId: "turn-text-2", ownerId: 7, personalityId: 42, channel: "text" });
    expect(store.get("turn-text-2", 8)).toBeNull();
    expect(store.transition({ turnId: "turn-text-2", ownerId: 8, nextState: "generating" }))
      .toMatchObject({ ok: false, statusCode: 404 });
    expect(store.transition({ turnId: "turn-text-2", ownerId: 7, nextState: "completed" }))
      .toMatchObject({ ok: false, statusCode: 409 });
  });

  it("treats a same-owner retry as an idempotent duplicate and rejects owner collisions", () => {
    store.create({ turnId: "turn-text-3", ownerId: 7, personalityId: 42, channel: "text" });
    expect(store.create({ turnId: "turn-text-3", ownerId: 7, personalityId: 42, channel: "text" }).created).toBe(false);
    expect(() => store.create({ turnId: "turn-text-3", ownerId: 8, personalityId: 42, channel: "text" }))
      .toThrow(expect.objectContaining({ statusCode: 409 }));
  });

  it("allows a snapshot to be enriched after acceptance without a fake state transition", () => {
    store.create({ turnId: "turn-text-4", ownerId: null, personalityId: 42, channel: "text" });
    store.transition({
      turnId: "turn-text-4",
      ownerId: null,
      nextState: "accepted",
      snapshot: { turn: { turnId: "turn-text-4", lifecycle: "accepted" }, context: { currentMessage: "Hello" } },
    });
    expect(store.get("turn-text-4", null).snapshot.context.currentMessage).toBe("Hello");
    expect(store.events("turn-text-4", null)).toHaveLength(1);
  });
});
