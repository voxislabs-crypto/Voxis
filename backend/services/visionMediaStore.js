import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const JPEG_DATA_URL = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/;
const MAX_FRAME_BYTES = 450 * 1024;
const UUID_JPEG_PATH = /^media\/[0-9a-f-]{36}\.jpg$/;

function fail(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  throw error;
}

function configuredRoot() {
  const configured = String(process.env.VOXIS_VISION_PHOTOS_DIR || "").trim();
  const serviceDirectory = path.dirname(fileURLToPath(import.meta.url));
  const root = configured || path.resolve(serviceDirectory, "../storage/vision");
  const absolute = process.platform === "win32"
    ? path.win32.isAbsolute(root)
    : path.isAbsolute(root);
  if (!root || !absolute) {
    fail("Vision media storage is unavailable. Set VOXIS_VISION_PHOTOS_DIR to an absolute local path.", 503);
  }
  return path.resolve(root);
}

function decodeJpeg(dataUrl) {
  const match = typeof dataUrl === "string" ? dataUrl.match(JPEG_DATA_URL) : null;
  if (!match || match[1].length % 4 !== 0) fail("A JPEG image is required.");
  const bytes = Buffer.from(match[1], "base64");
  if (
    bytes.length < 4
    || bytes.length > MAX_FRAME_BYTES
    || bytes[0] !== 0xff
    || bytes[1] !== 0xd8
    || bytes.at(-2) !== 0xff
    || bytes.at(-1) !== 0xd9
  ) {
    fail("The image must be a valid JPEG no larger than 450 KB.");
  }
  return bytes;
}

function assertWithinRoot(root, candidate) {
  const relative = path.relative(root, candidate);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    fail("The resolved vision media path is outside the configured photo folder.", 500);
  }
}

async function getRealRoot() {
  const root = configuredRoot();
  await mkdir(root, { recursive: true });
  return realpath(root);
}

export async function saveVisionMedia(dataUrl) {
  const bytes = decodeJpeg(dataUrl);
  const root = await getRealRoot();
  const mediaDirectory = path.join(root, "media");
  await mkdir(mediaDirectory, { recursive: true });
  const realMediaDirectory = await realpath(mediaDirectory);
  assertWithinRoot(root, realMediaDirectory);

  const id = randomUUID();
  const relativePath = `media/${id}.jpg`;
  const destination = path.join(realMediaDirectory, `${id}.jpg`);
  assertWithinRoot(root, destination);
  await writeFile(destination, bytes, { flag: "wx", mode: 0o600 });

  return {
    id,
    storageKey: relativePath,
    relativePath,
    mimeType: "image/jpeg",
    byteSize: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

export const localVisionMediaStore = Object.freeze({
  save: saveVisionMedia,
  delete: deleteVisionMedia,
});

export async function deleteVisionMedia(relativePath) {
  if (typeof relativePath !== "string" || !UUID_JPEG_PATH.test(relativePath)) {
    fail("The stored vision media path is invalid.", 500);
  }
  const root = await getRealRoot();
  const destination = path.resolve(root, ...relativePath.split("/"));
  assertWithinRoot(root, destination);
  try {
    const realDestination = await realpath(destination);
    assertWithinRoot(root, realDestination);
    await unlink(realDestination);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
}
