import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  deleteSelfReferenceImage,
  saveSelfReferenceImage,
} from "../services/visualIdentityStore.js";

const originalRoot = process.env.VOXIS_VISION_PHOTOS_DIR;
let tempRoot;

afterEach(async () => {
  if (originalRoot === undefined) delete process.env.VOXIS_VISION_PHOTOS_DIR;
  else process.env.VOXIS_VISION_PHOTOS_DIR = originalRoot;
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true });
    tempRoot = undefined;
  }
});

describe("visualIdentityStore", () => {
  it("writes only consented JPEG data under the configured local photo root", async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), "voxis-vision-"));
    process.env.VOXIS_VISION_PHOTOS_DIR = tempRoot;
    const imageBytes = Buffer.from([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]);
    const image = `data:image/jpeg;base64,${imageBytes.toString("base64")}`;

    const relativePath = await saveSelfReferenceImage(image);
    expect(relativePath).toMatch(/^profiles\/self\/[0-9a-f-]{36}\.jpg$/);
    expect(await readFile(path.join(tempRoot, ...relativePath.split("/")))).toEqual(imageBytes);

    await deleteSelfReferenceImage(relativePath);
    await expect(readFile(path.join(tempRoot, ...relativePath.split("/")))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("fails closed when the local image directory is invalid", async () => {
    process.env.VOXIS_VISION_PHOTOS_DIR = "relative/photos";
    await expect(saveSelfReferenceImage("data:image/jpeg;base64,/9gBAv/Z"))
      .rejects.toMatchObject({ statusCode: 503 });
  });

  it("rejects invalid images and paths outside the profile folder", async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), "voxis-vision-"));
    process.env.VOXIS_VISION_PHOTOS_DIR = tempRoot;

    await expect(saveSelfReferenceImage("data:image/png;base64,AAAA"))
      .rejects.toThrow(/JPEG reference image/);
    await expect(deleteSelfReferenceImage("../outside.jpg"))
      .rejects.toThrow(/stored reference-image path is invalid/);
  });
});
