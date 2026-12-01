import fs from "fs";
import path from "path";

import { redactSensitiveText } from "./sourceInspectorService.js";

export const DRIVE_ROOT = "X:\\";

export const LIMITS = {
  maxReadBytes: 1024 * 1024,
  maxReturnedChars: 96 * 1024,
  maxReadLines: 400,
  maxListEntries: 200,
  maxSearchHits: 30,
  maxFilesScanned: 600,
  maxSearchFileBytes: 256 * 1024,
  maxSearchDepth: 12,
  maxQueryChars: 120,
  minQueryChars: 2,
  maxExcerptChars: 200,
  maxPathChars: 500,
  maxDepth: 40,
};

const DENIED_TOP_LEVEL = new Set([
  "keys",
  "windowsapps",
  "program files",
  "program files (x86)",
  "$recycle.bin",
  "system volume information",
  "deliveryoptimization",
  "dockerdata",
  "dockerdesktop",
  "ollamamodels",
  "recovery",
]);

const HEAVY_TOP_LEVEL = new Set([
  "users",
  "c-drive-offload",
  "download",
  "temp",
  "tmp",
  "dockersandboxes",
  "nvm4w",
  "ollama",
  "microsoft vs code",
]);

const DENIED_SEGMENTS = new Set([
  ".git",
  ".hg",
  ".svn",
  ".venv",
  "venv",
  "__pycache__",
  "node_modules",
  ".next",
  ".cache",
  ".swc",
  "dist",
  "build",
  ".ssh",
  ".gnupg",
  ".aws",
  ".azure",
  ".kube",
  ".docker",
  "secrets",
  ".secrets",
  "credentials",
  "appdata",
  "sfx-cache",
  "loop-cache",
  "voice-samples",
  "voice-services",
  "coverage",
  ".dropstone",
]);

const PORTAL_PRIVATE_SEGMENTS = new Set([
  "backups",
  "approvals",
  "logs",
  ".venv",
  "__pycache__",
]);

const SECRET_BASENAMES = new Set([
  ".env",
  ".portal-token",
  ".portal-approval-key",
  "id_rsa",
  "id_rsa.pub",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  ".netrc",
  "_netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  ".htpasswd",
  "credentials",
  "credentials.json",
  "secrets.json",
  "secrets.yaml",
  "secrets.yml",
  "secrets.toml",
  "kubeconfig",
  "service-account.json",
]);

const SECRET_EXTENSIONS = new Set([
  ".pem",
  ".key",
  ".pfx",
  ".p12",
  ".jks",
  ".keystore",
  ".ppk",
  ".kdbx",
  ".ovpn",
  ".der",
  ".pyc",
  ".sqlite",
  ".sqlite3",
  ".db",
]);

const BINARY_EXTENSIONS = new Set([
  ".exe",
  ".dll",
  ".bin",
  ".gguf",
  ".onnx",
  ".safetensors",
  ".pt",
  ".pth",
  ".zip",
  ".7z",
  ".rar",
  ".iso",
  ".img",
  ".mp3",
  ".mp4",
  ".wav",
  ".flac",
  ".ogg",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".pdf",
  ".woff",
  ".woff2",
  ".ttf",
  ".pak",
  ".asar",
]);

const TEXT_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".json",
  ".md",
  ".css",
  ".scss",
  ".html",
  ".htm",
  ".yml",
  ".yaml",
  ".rhai",
  ".ps1",
  ".sh",
  ".bat",
  ".cmd",
  ".txt",
  ".sql",
  ".toml",
  ".xml",
  ".csv",
  ".py",
  ".rb",
  ".go",
  ".rs",
  ".java",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".cs",
  ".php",
  ".lua",
  ".vue",
  ".svelte",
  ".ini",
  ".cfg",
  ".conf",
  ".log",
  ".gitignore",
  ".env.example",
]);

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

export class DriveReaderError extends Error {
  constructor(message) {
    super(message);
    this.name = "DriveReaderError";
  }
}

function fail(message) {
  throw new DriveReaderError(message);
}

function isSecretName(name) {
  const lower = String(name || "").toLowerCase();
  if (!lower) return false;
  if (lower === ".env" || lower.startsWith(".env.")) return true;
  if (lower.startsWith(".portal-")) return true;
  if (SECRET_BASENAMES.has(lower)) return true;
  return SECRET_EXTENSIONS.has(path.win32.extname(lower));
}

function isDenied(parts) {
  if (!parts.length) return false;
  if (DENIED_TOP_LEVEL.has(parts[0].toLowerCase())) return true;
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (DENIED_SEGMENTS.has(lower) || isSecretName(part)) return true;
  }
  const portalAt = parts.findIndex((part) => part.toLowerCase() === "mcp portals");
  if (portalAt >= 0) {
    const rest = parts.slice(portalAt + 1);
    if (rest.some((part) => PORTAL_PRIVATE_SEGMENTS.has(part.toLowerCase()))) return true;
  }
  return false;
}

function isInsideRoot(rootReal, candidate) {
  const relative = path.win32.relative(rootReal, candidate);
  if (relative === "") return true;
  if (relative.startsWith("..") || path.win32.isAbsolute(relative)) return false;
  return !relative.split(/[\\/]+/).includes("..");
}

function lexicalParts(rootReal, inputPath, { allowEmpty = false } = {}) {
  const raw = String(inputPath ?? "").trim();
  if (!raw || raw === "." || raw === "/" || raw === "\\") {
    if (allowEmpty) return [];
    fail("A path is required.");
  }
  if (raw.length > LIMITS.maxPathChars) fail("Path is too long.");
  if (raw.includes("\0")) fail("That path is outside the drive.");
  if (raw.startsWith("\\\\") || raw.startsWith("//")) fail("That path is outside the drive.");
  if (/^[A-Za-z]:[^\\/]/.test(raw)) fail("That path is outside the drive.");

  const unified = raw.replace(/\//g, "\\");
  const driveSplit = path.win32.parse(unified);
  const remainder = driveSplit.root ? unified.slice(driveSplit.root.length) : unified;
  if (remainder.includes(":")) fail("That path is outside the drive.");

  let absolute;
  if (path.win32.isAbsolute(unified)) {
    absolute = path.win32.normalize(unified);
  } else {
    absolute = path.win32.normalize(path.win32.join(rootReal, unified));
  }

  const relative = path.win32.relative(rootReal, absolute);
  if (!isInsideRoot(rootReal, absolute)) fail("That path is outside the drive.");
  const parts = relative.split(/[\\/]+/).filter((part) => part && part !== ".");
  if (parts.length > LIMITS.maxDepth) fail("That path is outside the drive.");
  for (const part of parts) {
    if (part === "..") fail("That path is outside the drive.");
    if (part.endsWith(" ") || part.endsWith(".")) fail("That path is not available.");
    if (WINDOWS_RESERVED.test(part)) fail("That path is not available.");
    if ([...part].some((character) => character.charCodeAt(0) < 32)) {
      fail("That path is outside the drive.");
    }
  }
  if (isDenied(parts)) fail("That path is not available.");
  return parts;
}

async function resolveInside(rootReal, parts) {
  let current = rootReal;
  for (let index = 0; index < parts.length; index += 1) {
    const next = path.win32.join(current, parts[index]);
    let listed;
    try {
      listed = await fs.promises.lstat(next);
    } catch (error) {
      if (error?.code === "ENOENT") fail("That path was not found.");
      fail("That path is not available.");
    }
    if (listed.isSymbolicLink()) {
      let real;
      try {
        real = await fs.promises.realpath(next);
      } catch {
        fail("That path is not available.");
      }
      if (!isInsideRoot(rootReal, real)) fail("That path is outside the drive.");
      current = real;
      continue;
    }
    current = next;
  }

  let real = current;
  try {
    real = await fs.promises.realpath(current);
  } catch (error) {
    if (error?.code === "ENOENT") fail("That path was not found.");
    fail("That path is not available.");
  }
  if (!isInsideRoot(rootReal, real)) fail("That path is outside the drive.");
  const relative = path.win32.relative(rootReal, real);
  const resolvedParts = relative.split(/[\\/]+/).filter(Boolean);
  if (isDenied(resolvedParts)) fail("That path is not available.");
  return real;
}

function displayPath(rootReal, real) {
  const relative = path.win32.relative(rootReal, real);
  if (!relative) return rootReal;
  return path.win32.join(rootReal, relative);
}

function extensionOf(name) {
  return path.win32.extname(String(name || "")).toLowerCase();
}

function classifiedExtension(name) {
  const extension = extensionOf(name);
  if (BINARY_EXTENSIONS.has(extension)) return "binary";
  if (TEXT_EXTENSIONS.has(extension)) return "text";
  return "unknown";
}

async function readBoundedText(real, size) {
  const toRead = Math.min(size, LIMITS.maxReadBytes);
  const handle = await fs.promises.open(real, "r");
  try {
    const buffer = Buffer.alloc(toRead);
    await handle.read(buffer, 0, toRead, 0);
    const probe = buffer.subarray(0, Math.min(buffer.length, 8192));
    if (probe.includes(0)) fail("That file is not text.");
    return {
      text: buffer.toString("utf8"),
      truncatedBySize: size > LIMITS.maxReadBytes,
    };
  } finally {
    await handle.close();
  }
}

async function assertTextFile(real) {
  const listed = await fs.promises.lstat(real);
  if (!listed.isFile()) fail("That path is a folder.");
  const base = path.win32.basename(real);
  if (isSecretName(base)) fail("That path is not available.");
  const kind = classifiedExtension(base);
  if (kind === "binary") fail("That file is not text.");
  return listed;
}

export function createDriveReader({ root = DRIVE_ROOT } = {}) {
  let rootRealPromise = null;

  async function getRoot() {
    if (!rootRealPromise) {
      rootRealPromise = fs.promises.realpath(root).catch(() => {
        rootRealPromise = null;
        fail("The drive is not available.");
      });
    }
    return rootRealPromise;
  }

  async function resolveRequest(inputPath, { allowEmpty = false } = {}) {
    const rootReal = await getRoot();
    const parts = lexicalParts(rootReal, inputPath, { allowEmpty });
    const real = await resolveInside(rootReal, parts);
    return { rootReal, real, parts };
  }

  async function listFolder(request = {}) {
    const { rootReal, real } = await resolveRequest(request.path, { allowEmpty: true });
    let listed;
    try {
      listed = await fs.promises.lstat(real);
    } catch {
      fail("That path is not available.");
    }
    if (!listed.isDirectory()) fail("That path is a file.");

    let dirents = [];
    try {
      dirents = await fs.promises.readdir(real, { withFileTypes: true });
    } catch {
      fail("That path is not available.");
    }

    dirents.sort((left, right) => {
      const leftDir = left.isDirectory() ? 0 : 1;
      const rightDir = right.isDirectory() ? 0 : 1;
      if (leftDir !== rightDir) return leftDir - rightDir;
      return left.name.localeCompare(right.name);
    });

    const entries = [];
    let omitted = 0;
    let truncated = false;
    for (const entry of dirents) {
      const child = path.win32.join(real, entry.name);
      let childStat;
      try {
        childStat = await fs.promises.lstat(child);
      } catch {
        omitted += 1;
        continue;
      }
      const childParts = path.win32.relative(rootReal, child).split(/[\\/]+/).filter(Boolean);
      if (childStat.isSymbolicLink() || isDenied(childParts) || (!childStat.isDirectory() && !childStat.isFile())) {
        omitted += 1;
        continue;
      }
      if (entries.length >= LIMITS.maxListEntries) {
        truncated = true;
        break;
      }
      entries.push({
        name: entry.name,
        kind: childStat.isDirectory() ? "dir" : "file",
        bytes: childStat.isFile() ? childStat.size : null,
      });
    }

    return {
      path: displayPath(rootReal, real),
      entries,
      omitted,
      truncated,
    };
  }

  async function readFile(request = {}) {
    const startLine = normalizeStartLine(request.startLine);
    const { rootReal, real } = await resolveRequest(request.path);
    const listed = await assertTextFile(real);
    const loaded = await readBoundedText(real, listed.size);
    const lines = splitLines(loaded.text);
    const startIndex = Math.min(startLine - 1, lines.length);
    const selected = lines.slice(startIndex, startIndex + LIMITS.maxReadLines);
    let content = redactSensitiveText(selected.join("\n"));
    let truncated = loaded.truncatedBySize || startIndex + selected.length < lines.length;
    if (content.length > LIMITS.maxReturnedChars) {
      content = content.slice(0, LIMITS.maxReturnedChars);
      truncated = true;
    }
    const endLine = selected.length ? startIndex + selected.length : startIndex;
    return {
      path: displayPath(rootReal, real),
      startLine: selected.length ? startIndex + 1 : startLine,
      endLine,
      totalLines: lines.length,
      truncated,
      content,
    };
  }

  async function searchFiles(request = {}) {
    const query = String(request.query ?? "");
    if (query.length < LIMITS.minQueryChars || query.length > LIMITS.maxQueryChars) {
      fail(`Query must be ${LIMITS.minQueryChars} to ${LIMITS.maxQueryChars} characters.`);
    }
    if (query.includes("\0")) fail("Query must be 2 to 120 characters.");
    const needle = query.toLowerCase();
    const { rootReal, real } = await resolveRequest(request.path, { allowEmpty: true });
    let startStat;
    try {
      startStat = await fs.promises.lstat(real);
    } catch {
      fail("That path is not available.");
    }
    if (startStat.isSymbolicLink()) fail("That path is not available.");
    if (startStat.isFile()) {
      const one = await searchOneFile(rootReal, real, needle, query);
      return {
        path: displayPath(rootReal, real),
        query,
        matches: one ? [one] : [],
        truncated: false,
        scanned: 1,
      };
    }
    if (!startStat.isDirectory()) fail("That path is not available.");

    const startedAtRoot = path.win32.relative(rootReal, real) === "";
    const stack = [real];
    const matches = [];
    let scanned = 0;
    let truncated = false;

    while (stack.length && matches.length < LIMITS.maxSearchHits && scanned < LIMITS.maxFilesScanned) {
      const dir = stack.pop();
      if (depthFrom(real, dir) > LIMITS.maxSearchDepth) continue;
      let dirents = [];
      try {
        dirents = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of dirents) {
        if (matches.length >= LIMITS.maxSearchHits || scanned >= LIMITS.maxFilesScanned) {
          truncated = true;
          break;
        }
        const child = path.win32.join(dir, entry.name);
        let childStat;
        try {
          childStat = await fs.promises.lstat(child);
        } catch {
          continue;
        }
        if (childStat.isSymbolicLink()) continue;
        const childParts = path.win32.relative(rootReal, child).split(/[\\/]+/).filter(Boolean);
        if (isDenied(childParts)) continue;
        if (childStat.isDirectory()) {
          if (startedAtRoot && childParts.length === 1 && HEAVY_TOP_LEVEL.has(childParts[0].toLowerCase())) {
            continue;
          }
          stack.push(child);
          continue;
        }
        if (!childStat.isFile()) continue;
        if (childStat.size > LIMITS.maxSearchFileBytes) continue;
        if (classifiedExtension(entry.name) === "binary") continue;
        scanned += 1;
        if (scanned % 25 === 0) {
          await new Promise((resolve) => setImmediate(resolve));
        }
        const hit = await searchOneFile(rootReal, child, needle, query);
        if (hit) matches.push(hit);
      }
    }

    if (scanned >= LIMITS.maxFilesScanned || matches.length >= LIMITS.maxSearchHits) {
      truncated = true;
    }

    return {
      path: displayPath(rootReal, real),
      query,
      matches,
      truncated,
      scanned,
    };
  }

  return {
    listFolder,
    searchFiles,
    readFile,
  };
}

function splitLines(text) {
  const lines = String(text || "").split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function normalizeStartLine(value) {
  if (value == null || value === "") return 1;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) fail("startLine must be a positive integer.");
  return number;
}

function depthFrom(startReal, candidate) {
  const relative = path.win32.relative(startReal, candidate);
  if (!relative) return 0;
  return relative.split(/[\\/]+/).filter(Boolean).length;
}

async function searchOneFile(rootReal, real, needle, query) {
  let listed;
  try {
    listed = await assertTextFile(real);
  } catch (error) {
    if (error instanceof DriveReaderError) return null;
    throw error;
  }
  if (listed.size > LIMITS.maxSearchFileBytes) return null;
  let loaded;
  try {
    loaded = await readBoundedText(real, listed.size);
  } catch (error) {
    if (error instanceof DriveReaderError) return null;
    throw error;
  }
  const lines = splitLines(loaded.text);
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].toLowerCase().includes(needle)) continue;
    return {
      path: displayPath(rootReal, real),
      line: index + 1,
      text: excerptLine(lines[index], query),
    };
  }
  return null;
}

function excerptLine(line, query) {
  const redacted = redactSensitiveText(line).replace(/\s+/g, " ").trim();
  const at = redacted.toLowerCase().indexOf(String(query || "").toLowerCase());
  if (at < 0) return redacted.slice(0, LIMITS.maxExcerptChars);
  const start = Math.max(0, at - 40);
  const slice = redacted.slice(start, start + LIMITS.maxExcerptChars);
  return `${start > 0 ? "..." : ""}${slice}`;
}
