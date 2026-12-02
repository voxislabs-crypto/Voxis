import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { deleteVisionMedia, saveVisionMedia } from "../services/visionMediaStore.js";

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

describe("visionMediaStore", () => {
  it("stores a valid JPEG under a generated media id", async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), "voxis-media-"));
    process.env.VOXIS_VISION_PHOTOS_DIR = tempRoot;
    const imageBytes = Buffer.from([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]);

    const stored = await saveVisionMedia(
      `data:image/jpeg;base64,${imageBytes.toString("base64")}`,
    );

    expect(stored).toMatchObject({
      relativePath: expect.stringMatching(/^media\/[0-9a-f-]{36}\.jpg$/),
      mimeType: "image/jpeg",
      byteSize: imageBytes.length,
    });
    expect(stored.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await readFile(path.join(tempRoot, ...stored.relativePath.split("/"))))
      .toEqual(imageBytes);

    await deleteVisionMedia(stored.relativePath);
  });

  it("rejects invalid JPEG payloads and uses the local default storage root", async () => {
    await expect(saveVisionMedia("data:image/png;base64,AAAA"))
      .rejects.toMatchObject({ statusCode: 400 });

    delete process.env.VOXIS_VISION_PHOTOS_DIR;
    const stored = await saveVisionMedia("data:image/jpeg;base64,/9gBAv/Z");
    expect(stored.relativePath).toMatch(/^media\/[0-9a-f-]{36}\.jpg$/);
    await deleteVisionMedia(stored.relativePath);

    process.env.VOXIS_VISION_PHOTOS_DIR = "relative/path";
    await expect(saveVisionMedia("data:image/jpeg;base64,/9gBAv/Z"))
      .rejects.toMatchObject({ statusCode: 503 });
  });
});
