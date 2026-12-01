import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const state = { samples: [], nextId: 1 };
  const db = {
    prepare(sql) {
      return {
        run(...params) {
          if (sql.includes("INSERT INTO visual_identity_samples")) {
            const [userId, descriptorJson, imagePath, consentAt] = params;
            const sample = {
              id: state.nextId++,
              userId,
              profileType: "self",
              descriptorJson,
              imagePath,
              consentAt,
              createdAt: "2026-12-01 00:00:00",
            };
            state.samples.push(sample);
            return { lastInsertRowid: sample.id, changes: 1 };
          }
          if (sql.includes("DELETE FROM visual_identity_samples")) {
            const [id, userId] = params;
            const before = state.samples.length;
            state.samples = state.samples.filter((sample) => !(
              sample.id === id && sample.userId === userId && sample.profileType === "self"
            ));
            return { changes: before - state.samples.length };
          }
          return { changes: 0 };
        },
        get(...params) {
          if (sql.includes("COUNT(*)")) {
            const [userId] = params;
            return {
              count: state.samples.filter((sample) => (
                sample.userId === userId && sample.profileType === "self"
              )).length,
            };
          }
          return null;
        },
        all(...params) {
          const [userId] = params;
          return state.samples
            .filter((sample) => sample.userId === userId && sample.profileType === "self")
            .map((sample) => {
              if (sql.includes("descriptorJson")) {
                return {
                  id: sample.id,
                  descriptorJson: sample.descriptorJson,
                  consentAt: sample.consentAt,
                  createdAt: sample.createdAt,
                };
              }
              return { id: sample.id, imagePath: sample.imagePath };
            });
        },
      };
    },
    transaction(callback) {
      return callback;
    },
  };
  return { db, state };
});

vi.mock("../db/db.js", () => ({ default: mocks.db }));

const {
  createSelfVisualIdentitySample,
  deleteSelfVisualIdentitySamples,
  getSelfVisualIdentityImagePaths,
  listSelfVisualIdentitySamples,
  MAX_VISUAL_IDENTITY_SAMPLES,
} = await import("../models/visualIdentityModel.js");

const descriptor = Array(128).fill(0.01);
const imagePath = (index) => `profiles/self/00000000-0000-0000-0000-${String(index).padStart(12, "0")}.jpg`;

describe("visualIdentityModel", () => {
  beforeEach(() => {
    mocks.state.samples = [];
    mocks.state.nextId = 1;
  });

  it("stores bounded local self descriptors and returns no image paths to profile readers", () => {
    const sample = createSelfVisualIdentitySample({
      userId: 7,
      descriptor,
      imagePath: imagePath(1),
      consentAt: "2026-12-01T00:00:00.000Z",
    });

    expect(sample).toMatchObject({ id: 1, userId: 7, descriptor });
    expect(listSelfVisualIdentitySamples(7)).toEqual([{
      id: 1,
      descriptor,
      consentAt: "2026-12-01T00:00:00.000Z",
      createdAt: "2026-12-01 00:00:00",
    }]);
    expect(getSelfVisualIdentityImagePaths(7)).toEqual([{ id: 1, imagePath: imagePath(1) }]);
    expect(listSelfVisualIdentitySamples(8)).toEqual([]);
  });

  it("rejects malformed or over-limit samples before persistence", () => {
    expect(() => createSelfVisualIdentitySample({
      userId: 7,
      descriptor: [1, 2],
      imagePath: imagePath(1),
    })).toThrow(/128-value face descriptor/);
    expect(() => createSelfVisualIdentitySample({
      userId: 7,
      descriptor: Array(128).fill(Number.NaN),
      imagePath: imagePath(1),
    })).toThrow(/128-value face descriptor/);

    for (let index = 1; index <= MAX_VISUAL_IDENTITY_SAMPLES; index += 1) {
      createSelfVisualIdentitySample({
        userId: 7,
        descriptor,
        imagePath: imagePath(index),
      });
    }

    expect(() => createSelfVisualIdentitySample({
      userId: 7,
      descriptor,
      imagePath: imagePath(6),
    })).toThrow(/at most 5 reference images/);
    expect(listSelfVisualIdentitySamples(7)).toHaveLength(MAX_VISUAL_IDENTITY_SAMPLES);
  });

  it("deletes only the requested owner's selected samples", () => {
    createSelfVisualIdentitySample({ userId: 7, descriptor, imagePath: imagePath(1) });
    createSelfVisualIdentitySample({ userId: 8, descriptor, imagePath: imagePath(2) });

    expect(deleteSelfVisualIdentitySamples(7, [1])).toBe(1);
    expect(listSelfVisualIdentitySamples(7)).toEqual([]);
    expect(listSelfVisualIdentitySamples(8)).toHaveLength(1);
  });
});
