import { describe, expect, it } from "vitest";

import {
  evaluateVisionFrame,
  selectFreshVisionFrames,
  selectVisionFrames,
  shouldClearVisionFramesAfterSend,
} from "../../frontend/src/lib/visionFrameQuality.js";

function createImageData(width, height, pixelAt) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4;
      const value = pixelAt(x, y);
      data[offset] = value;
      data[offset + 1] = value;
      data[offset + 2] = value;
      data[offset + 3] = 255;
    }
  }
  return { data, width, height };
}

function makeFrame(id, capturedAt, quality) {
  return { id, capturedAt, dataUrl: `data:image/jpeg;base64,${id}`, quality };
}

function makeQuality({ score = 75, classification = "ACCEPTED", fingerprint = new Uint8Array(108).fill(100) } = {}) {
  return { score, classification, warnings: [], fingerprint };
}

describe("evaluateVisionFrame", () => {
  it("accepts a detailed, evenly exposed frame", () => {
    const imageData = createImageData(96, 72, (x, y) => ((x + y) % 2 ? 80 : 180));
    const result = evaluateVisionFrame(imageData);

    expect(result.classification).toBe("ACCEPTED");
    expect(result.score).toBeGreaterThan(50);
    expect(result.fingerprint).toHaveLength(108);
  });

  it("warns about blur, low light, and overexposure without rejecting recoverable frames", () => {
    const blurred = evaluateVisionFrame(createImageData(96, 72, () => 128));
    const lowLight = evaluateVisionFrame(createImageData(96, 72, (x, y) => ((x + y) % 2 ? 10 : 24)));
    const overexposed = evaluateVisionFrame(createImageData(96, 72, (x, y) => ((x + y) % 2 ? 232 : 244)));

    expect(blurred.classification).toBe("ACCEPTED_WITH_WARNING");
    expect(blurred.warnings).toContain("Somewhat blurry");
    expect(lowLight.warnings).toContain("Low light");
    expect(overexposed.warnings).toContain("Overexposed");
  });

  it("rejects malformed or nearly clipped frames", () => {
    const malformed = evaluateVisionFrame({ data: [], width: 0, height: 0 });
    const clipped = evaluateVisionFrame(createImageData(96, 72, () => 0));

    expect(malformed.classification).toBe("REJECTED");
    expect(clipped.classification).toBe("REJECTED");
    expect(clipped.warnings).toContain("Nearly all pixels are clipped.");
  });
});

describe("selectVisionFrames", () => {
  it("prefers higher-quality frames and preserves temporal order", () => {
    const earlier = makeFrame("earlier", 100, makeQuality({ score: 60, fingerprint: new Uint8Array(108).fill(25) }));
    const clearer = makeFrame("clearer", 200, makeQuality({ score: 95, fingerprint: new Uint8Array(108).fill(180) }));
    const selected = selectVisionFrames([earlier, clearer], 1);

    expect(selected.selected).toEqual([clearer]);
    expect(selected.frameStatuses).toEqual([
      { id: "earlier", status: "NOT_SELECTED" },
      { id: "clearer", status: "ACCEPTED" },
    ]);
  });

  it("drops redundant frames while retaining distinct temporal context", () => {
    const first = makeFrame("first", 100, makeQuality({ score: 90 }));
    const duplicate = makeFrame("duplicate", 200, makeQuality({ score: 80 }));
    const distinct = makeFrame("distinct", 300, makeQuality({
      score: 70,
      fingerprint: new Uint8Array(108).fill(180),
    }));
    const selected = selectVisionFrames([first, duplicate, distinct], 3);

    expect(selected.selected.map((frame) => frame.id)).toEqual(["first", "distinct"]);
    expect(selected.frameStatuses.find((frame) => frame.id === "duplicate").status).toBe("DUPLICATE");
  });

  it("excludes rejected frames when a usable frame exists and sends the best fallback otherwise", () => {
    const unusable = makeFrame("unusable", 100, makeQuality({ score: 0, classification: "REJECTED" }));
    const usable = makeFrame("usable", 200, makeQuality({ score: 30, classification: "ACCEPTED_WITH_WARNING" }));
    const oneUsable = selectVisionFrames([unusable, usable]);
    const fallback = selectVisionFrames([unusable]);

    expect(oneUsable.selected).toEqual([usable]);
    expect(oneUsable.frameStatuses[0].status).toBe("REJECTED");
    expect(fallback.selected).toEqual([unusable]);
    expect(fallback.frameStatuses[0].status).toBe("LOW_QUALITY");
  });

  it("enforces the frame cap", () => {
    const frames = Array.from({ length: 5 }, (_, index) => makeFrame(
      `frame-${index}`,
      index,
      makeQuality({ score: 90 - index, fingerprint: Uint8Array.from({ length: 108 }, (_, cell) => cell * index % 255) }),
    ));

    expect(selectVisionFrames(frames, 3).selected).toHaveLength(3);
  });

  it("excludes retained frames older than the current-turn freshness window", () => {
    const now = 100_000;
    const stale = makeFrame("stale", now - 45_001, makeQuality());
    const current = makeFrame("current", now - 2_000, makeQuality({
      fingerprint: new Uint8Array(108).fill(180),
    }));

    expect(selectFreshVisionFrames([stale, current], 45_000, now)).toEqual([current]);
  });
});

describe("shouldClearVisionFramesAfterSend", () => {
  it("retains frames when the chat submission reports failure", () => {
    expect(shouldClearVisionFramesAfterSend(false)).toBe(false);
  });

  it("clears frames after a successful or legacy send result", () => {
    expect(shouldClearVisionFramesAfterSend(true)).toBe(true);
    expect(shouldClearVisionFramesAfterSend(undefined)).toBe(true);
  });
});
