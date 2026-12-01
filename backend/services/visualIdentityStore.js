import { randomUUID } from "node:crypto";
import { mkdir, realpath, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

const DEFAULT_WINDOWS_PHOTO_ROOT = "X:\\voxis\\vision\\photos";
const JPEG_DATA_URL = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/;
const MAX_REFERENCE_BYTES = 450 * 1024;
const UUID_JPEG_PATH = /^profiles\/self\/[0-9a-f-]{36}\.jpg$/;

function fail(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  throw error;
}

function configuredRoot() {
  const configured = String(process.env.VOXIS_VISION_PHOTOS_DIR || "").trim();
  const root = configured || (process.platform === "win32" ? DEFAULT_WINDOWS_PHOTO_ROOT : "");
  const absolute = process.platform === "win32"
    ? path.win32.isAbsolute(root)
    : path.isAbsolute(root);

  if (!root || !absolute) {
    fail(
      "Vision reference-image storage is unavailable. Set VOXIS_VISION_PHOTOS_DIR to an absolute local path.",
      503,
    );
  }

  return path.resolve(root);
}

function decodeJpeg(dataUrl) {
  const match = typeof dataUrl === "string" ? dataUrl.match(JPEG_DATA_URL) : null;
  if (!match || match[1].length % 4 !== 0) {
    fail("A JPEG reference image is required.");
  }

  const bytes = Buffer.from(match[1], "base64");
  if (
    bytes.length < 4
    || bytes.length > MAX_REFERENCE_BYTES
    || bytes[0] !== 0xff
    || bytes[1] !== 0xd8
    || bytes.at(-2) !== 0xff
    || bytes.at(-1) !== 0xd9
  ) {
    fail("The reference image must be a valid JPEG no larger than 450 KB.");
  }

  return bytes;
}

function assertWithinRoot(root, candidate) {
  const relative = path.relative(root, candidate);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    fail("The resolved vision image path is outside the configured photo folder.", 500);
  }
}

async function getRealRoot() {
  const root = configuredRoot();
  await mkdir(root, { recursive: true });
  return realpath(root);
}

export async function saveSelfReferenceImage(dataUrl) {
  const bytes = decodeJpeg(dataUrl);
  try {
    const root = await getRealRoot();
    const profileDirectory = path.join(root, "profiles", "self");
    await mkdir(profileDirectory, { recursive: true });
    const realProfileDirectory = await realpath(profileDirectory);
    assertWithinRoot(root, realProfileDirectory);

    const filename = `${randomUUID()}.jpg`;
    const destination = path.join(realProfileDirectory, filename);
    assertWithinRoot(root, destination);
    await writeFile(destination, bytes, { flag: "wx", mode: 0o600 });

    return `profiles/self/${filename}`;
  } catch (error) {
    if (["EACCES", "ENODEV", "ENOENT", "EPERM", "EROFS"].includes(error?.code)) {
      const storageError = new Error(
        "Cannot access the local vision photo folder. Confirm X:\\voxis\\vision\\photos exists and is writable.",
        { cause: error },
      );
      storageError.statusCode = 503;
      throw storageError;
    }
    throw error;
  }
}

export async function deleteSelfReferenceImage(relativePath) {
  if (typeof relativePath !== "string" || !UUID_JPEG_PATH.test(relativePath)) {
    fail("The stored reference-image path is invalid.", 500);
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
