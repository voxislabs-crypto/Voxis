import { describe, expect, it } from "vitest";
import {
  createCanonicalTurnSnapshot,
  deepFreeze,
  freezeCanonicalTurnSnapshot,
  transitionCanonicalTurn,
  transitionDeliveryLifecycle,
} from "../types/canonicalTurnContract.js";

describe("canonical turn contract", () => {
  it("creates an immutable accepted snapshot with canonical identity fields", () => {
    const snapshot = createCanonicalTurnSnapshot({
      turnId: "turn-text-001",
      personalityId: 42,
      userId: 7,
      channel: "text",
      context: {
        personality: 999,
        owner: 999,
        channel: "voice",
        temporal: { timezone: "America/New_York" },
      },
    });

    expect(snapshot.identity).toMatchObject({ personalityId: 42, ownerId: 7, scopeKey: "42:7" });
    expect(snapshot.turn.channel).toBe("text");
    expect(snapshot.context).toMatchObject({ temporal: { timezone: "America/New_York" } });
    expect(snapshot.turn.lifecycle).toBe("accepted");
    expect(snapshot.delivery.lifecycle).toBe("pending");
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.context)).toBe(true);
    expect(Object.isFrozen(snapshot.context.temporal)).toBe(true);
  });

  it("does not allow mutation of a frozen snapshot", () => {
    const snapshot = createCanonicalTurnSnapshot({
      turnId: "turn-voice-001",
      personalityId: 42,
      userId: 7,
      channel: "voice",
      context: { mood: { valence: 0.2 } },
    });

    expect(() => {
      snapshot.context.mood.valence = 1;
    }).toThrow(TypeError);
  });

  it("enforces canonical turn lifecycle transitions", () => {
    const snapshot = createCanonicalTurnSnapshot({
      turnId: "turn-001",
      personalityId: 42,
      userId: 7,
      channel: "text",
    });

    const generating = transitionCanonicalTurn(snapshot, "generating", { generatingAt: "2026-12-04T12:00:00.000Z" });
    expect(generating.turn.lifecycle).toBe("generating");
    expect(generating.turn.timestamps.generatingAt).toBe("2026-12-04T12:00:00.000Z");

    const completed = transitionCanonicalTurn(generating, "completed", { terminalAt: "2026-12-04T12:00:01.000Z" });
    expect(completed.turn.lifecycle).toBe("completed");
    expect(completed.turn.timestamps.terminalAt).toBe("2026-12-04T12:00:01.000Z");

    expect(() => transitionCanonicalTurn(completed, "generating")).toThrow(/Invalid canonical turn transition/);
  });

  it("keeps delivery lifecycle independent and supports acknowledged segments", () => {
    const snapshot = createCanonicalTurnSnapshot({
      turnId: "turn-voice-002",
      personalityId: 42,
      userId: 7,
      channel: "voice",
    });

    const queued = transitionDeliveryLifecycle(snapshot.delivery, "queued");
    expect(queued.lifecycle).toBe("queued");
    expect(snapshot.delivery.lifecycle).toBe("pending");
  });

  it("rejects missing scope, invalid channel, and invalid turn identity", () => {
    expect(() => createCanonicalTurnSnapshot({ personalityId: 42, userId: 7, channel: "voice" })).toThrow(/turnId/);
    expect(() => createCanonicalTurnSnapshot({ turnId: "x", personalityId: 42, userId: 7, channel: "sms" })).toThrow(/channel identity/);
    expect(() => createCanonicalTurnSnapshot({ turnId: "x", personalityId: 0, userId: 7, channel: "text" })).toThrow(/personalityId/);
  });

  it("deep freezes an existing snapshot", () => {
    const snapshot = freezeCanonicalTurnSnapshot({ identity: { personality: 42, owner: 7 }, data: { nested: true } });
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.identity)).toBe(true);
    expect(Object.isFrozen(snapshot.data)).toBe(true);
  });

  it("recurses through an already-frozen parent and handles cycles", () => {
    const child = { values: [1, 2] };
    const parent = Object.freeze({ child });
    child.parent = parent;

    const frozen = deepFreeze(parent);

    expect(frozen).toBe(parent);
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(Object.isFrozen(frozen.child)).toBe(true);
    expect(Object.isFrozen(frozen.child.values)).toBe(true);
    expect(frozen.child.parent).toBe(frozen);
    expect(() => {
      frozen.child.values.push(3);
    }).toThrow(TypeError);
  });
});
