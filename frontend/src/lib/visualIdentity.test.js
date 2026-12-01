import { describe, expect, it } from "vitest";
import {
  classifyFaceDescriptors,
  FACE_DESCRIPTOR_SIZE,
  REQUIRED_SELF_SAMPLES,
} from "./visualIdentity.js";

const descriptor = (value) => Array(FACE_DESCRIPTOR_SIZE).fill(value);
const samples = Array.from({ length: REQUIRED_SELF_SAMPLES }, () => ({
  descriptor: descriptor(0),
}));

describe("visual identity matching", () => {
  it("recognizes only a close match against a complete self profile", () => {
    expect(classifyFaceDescriptors([{
      descriptor: descriptor(0.005),
      box: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
    }], samples)).toEqual({
      subject: "self",
      matchedBox: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
      faceCount: 1,
      otherFaceCount: 0,
    });

    expect(classifyFaceDescriptors([{
      descriptor: descriptor(0.1),
      box: { x: 0, y: 0, width: 1, height: 1 },
    }], samples).subject).toBe("unknown");
  });

  it("does not label faces before enrollment is complete or when a frame is ambiguous", () => {
    const detection = {
      descriptor: descriptor(0),
      box: { x: 0, y: 0, width: 1, height: 1 },
    };

    expect(classifyFaceDescriptors([detection], samples.slice(0, 2)).subject).toBe("unknown");
    expect(classifyFaceDescriptors([detection, detection], samples)).toMatchObject({
      subject: "unknown",
      matchedBox: null,
      faceCount: 2,
      otherFaceCount: 2,
    });
  });

  it("identifies one enrolled face while leaving additional people unidentified", () => {
    expect(classifyFaceDescriptors([
      { descriptor: descriptor(0), box: { x: 0.1, y: 0.2, width: 0.2, height: 0.3 } },
      { descriptor: descriptor(0.1), box: { x: 0.6, y: 0.2, width: 0.2, height: 0.3 } },
    ], samples)).toMatchObject({
      subject: "self",
      matchedBox: { x: 0.1, y: 0.2, width: 0.2, height: 0.3 },
      faceCount: 2,
      otherFaceCount: 1,
    });
  });
});
