import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearTurnAppraisalCache,
  getOrComputeTurnAppraisal,
  getTurnAppraisalCacheSize,
} from "../services/turnAppraisalCache.js";

beforeEach(() => clearTurnAppraisalCache());

describe("turn-scoped appraisal cache", () => {
  it("reuses an appraisal only for the same turn, owner, persona, and input", async () => {
    const compute = vi.fn(async () => ({ valenceImpact: -0.2, confidence: 0.9 }));
    const args = {
      turnId: "turn-1",
      userId: 7,
      personalityId: 42,
      input: { message: "That was rude.", mood: { valence: 0.1 } },
      compute,
    };
    const first = await getOrComputeTurnAppraisal(args);
    const second = await getOrComputeTurnAppraisal(args);
    expect(first).toMatchObject({ cacheHit: false, cacheable: true });
    expect(second).toMatchObject({ cacheHit: true, cacheable: true });
    expect(compute).toHaveBeenCalledTimes(1);
    expect(getTurnAppraisalCacheSize()).toBe(1);
  });

  it("does not reuse across users, personas, turns, or changed context", async () => {
    const compute = vi.fn(async () => ({ confidence: 0.8 }));
    const base = {
      turnId: "turn-2",
      userId: 7,
      personalityId: 42,
      input: { message: "Fine." },
      compute,
    };
    await getOrComputeTurnAppraisal(base);
    await getOrComputeTurnAppraisal({ ...base, userId: 8 });
    await getOrComputeTurnAppraisal({ ...base, personalityId: 43 });
    await getOrComputeTurnAppraisal({ ...base, turnId: "turn-3" });
    await getOrComputeTurnAppraisal({ ...base, input: { message: "Actually, no." } });
    expect(compute).toHaveBeenCalledTimes(5);
  });

  it("bypasses caching when stable turn identity is missing", async () => {
    const compute = vi.fn(async () => ({ confidence: 0.5 }));
    const args = { personalityId: 42, userId: 7, input: {}, compute };
    const first = await getOrComputeTurnAppraisal(args);
    const second = await getOrComputeTurnAppraisal(args);
    expect(first.cacheable).toBe(false);
    expect(second.cacheable).toBe(false);
    expect(compute).toHaveBeenCalledTimes(2);
    expect(getTurnAppraisalCacheSize()).toBe(0);
  });

  it("removes failed computations instead of caching failures", async () => {
    const compute = vi.fn()
      .mockRejectedValueOnce(new Error("provider failed"))
      .mockResolvedValueOnce({ confidence: 0.7 });
    const args = { turnId: "turn-4", userId: 7, personalityId: 42, input: {}, compute };
    await expect(getOrComputeTurnAppraisal(args)).rejects.toThrow("provider failed");
    const recovered = await getOrComputeTurnAppraisal(args);
    expect(recovered.value).toEqual({ confidence: 0.7 });
    expect(recovered.cacheHit).toBe(false);
  });
});
