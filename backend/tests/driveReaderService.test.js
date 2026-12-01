import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";

import { createDriveReader, DriveReaderError } from "../services/driveReaderService.js";

const cleanups = [];

function track(root, outside = "", linkPath = "") {
  cleanups.push(() => {
    if (linkPath) fs.rmSync(linkPath, { recursive: false, force: true });
    if (root) fs.rmSync(root, { recursive: true, force: true });
    if (outside) fs.rmSync(outside, { recursive: true, force: true });
  });
}

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "voxis-drive-"));
  track(root);
  return root;
}

afterEach(() => {
  while (cleanups.length) cleanups.pop()();
});

function tree(root) {
  fs.mkdirSync(path.join(root, "Almanac"), { recursive: true });
  fs.mkdirSync(path.join(root, "Keys"), { recursive: true });
  fs.mkdirSync(path.join(root, "project", "node_modules", "pkg"), { recursive: true });
  fs.mkdirSync(path.join(root, "mcp portals", "logs"), { recursive: true });
  fs.mkdirSync(path.join(root, "Users", "notes"), { recursive: true });
  fs.writeFileSync(path.join(root, "Almanac", "README.md"), "alpha line\r\nbeta needle\r\n");
  fs.writeFileSync(path.join(root, "Almanac", "secret.env"), "TOKEN=nope\n");
  fs.writeFileSync(path.join(root, ".env"), "API_KEY=\"super-secret-value\"\nNEEDLE-ENV\n");
  fs.writeFileSync(path.join(root, "Keys", "vault.txt"), "NEEDLE-KEYS\n");
  fs.writeFileSync(path.join(root, "project", "app.js"), "const token = \"quoted-token-value\";\nexport const ready = true;\n");
  fs.writeFileSync(path.join(root, "project", "node_modules", "pkg", "index.js"), "NEEDLE-VENDOR\n");
  fs.writeFileSync(path.join(root, "mcp portals", "README.md"), "portal readme\n");
  fs.writeFileSync(path.join(root, "mcp portals", "logs", "portal-http.log"), "NEEDLE-LOG\n");
  fs.writeFileSync(path.join(root, "Users", "notes", "plain.txt"), "heavy-note-marker\n");
  fs.writeFileSync(path.join(root, "notes.sqlite"), "NEEDLE-DB");
  fs.writeFileSync(path.join(root, "picture.png"), "not-really-a-png");
}

describe("drive reader", () => {
  it("lists a folder and hides secrets, denied roots, and dependency trees", async () => {
    const root = makeRoot();
    tree(root);
    const reader = createDriveReader({ root });
    const listed = await reader.listFolder({ path: root });
    const names = listed.entries.map((entry) => entry.name);

    expect(names).toContain("Almanac");
    expect(names).toContain("project");
    expect(names).not.toContain("Keys");
    expect(names).not.toContain(".env");
    expect(names).not.toContain("notes.sqlite");
    expect(listed.omitted).toBeGreaterThan(0);
    expect(JSON.stringify(listed)).not.toContain("NEEDLE-KEYS");
    expect(JSON.stringify(listed)).not.toContain("super-secret-value");
  });

  it("reads a text file with line numbers and redacts quoted secrets", async () => {
    const root = makeRoot();
    tree(root);
    const reader = createDriveReader({ root });
    const readme = await reader.readFile({ path: path.join(root, "Almanac", "README.md") });
    expect(readme.totalLines).toBe(2);
    expect(readme.content).toContain("beta needle");

    const source = await reader.readFile({ path: path.join(root, "project", "app.js"), startLine: 1 });
    expect(source.content).toContain("[redacted]");
    expect(source.content).not.toContain("quoted-token-value");
    expect(source.content).toContain("ready = true");
  });

  it("refuses secrets, databases, binary files, and portal private logs", async () => {
    const root = makeRoot();
    tree(root);
    const reader = createDriveReader({ root });
    const refused = [
      path.join(root, ".env"),
      path.join(root, "Keys", "vault.txt"),
      path.join(root, "notes.sqlite"),
      path.join(root, "picture.png"),
      path.join(root, "project", "node_modules", "pkg", "index.js"),
      path.join(root, "mcp portals", "logs", "portal-http.log"),
    ];

    for (const target of refused) {
      await expect(reader.readFile({ path: target })).rejects.toBeInstanceOf(DriveReaderError);
      try {
        await reader.readFile({ path: target });
      } catch (error) {
        expect(error.message).not.toContain("NEEDLE");
        expect(error.message).not.toContain("super-secret-value");
      }
    }

    const portalReadme = await reader.readFile({ path: path.join(root, "mcp portals", "README.md") });
    expect(portalReadme.content).toContain("portal readme");
  });

  it("searches project text and skips secrets, vendor trees, and heavy top-level folders", async () => {
    const root = makeRoot();
    tree(root);
    const reader = createDriveReader({ root });
    const found = await reader.searchFiles({ path: root, query: "beta needle" });
    expect(found.matches.map((match) => match.path).join("\n")).toContain("README.md");

    const hidden = await reader.searchFiles({ path: root, query: "NEEDLE" });
    const blob = JSON.stringify(hidden);
    expect(blob).not.toContain("NEEDLE-ENV");
    expect(blob).not.toContain("NEEDLE-KEYS");
    expect(blob).not.toContain("NEEDLE-VENDOR");
    expect(blob).not.toContain("NEEDLE-LOG");
    expect(blob).not.toContain("NEEDLE-DB");

    const fromRoot = await reader.searchFiles({ path: root, query: "heavy-note-marker" });
    expect(JSON.stringify(fromRoot.matches)).not.toContain("heavy-note-marker");
    const fromUsers = await reader.searchFiles({
      path: path.join(root, "Users"),
      query: "heavy-note-marker",
    });
    expect(fromUsers.matches.map((match) => match.text).join("\n")).toContain("heavy-note-marker");
  });

  it("rejects traversal, another drive, and a junction that leaves the root", async () => {
    const root = makeRoot();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "voxis-drive-out-"));
    const linkPath = path.join(root, "escape");
    fs.writeFileSync(path.join(outside, "secret.txt"), "OUTSIDE-SECRET");
    fs.symlinkSync(outside, linkPath, "junction");
    track(root, outside, linkPath);
    fs.writeFileSync(path.join(root, "inside.txt"), "inside only\n");

    const reader = createDriveReader({ root });
    await expect(reader.readFile({ path: path.join(root, "escape", "secret.txt") })).rejects.toThrow(/outside the drive|not available/);
    await expect(reader.readFile({ path: path.win32.join(root, "..", "secret.txt") })).rejects.toThrow(/outside the drive/);
    await expect(reader.readFile({ path: "X:\\Keys\\vault.txt" })).rejects.toThrow(/outside the drive/);
    await expect(reader.readFile({ path: "readme.txt:stream" })).rejects.toThrow(/outside the drive/);

    const searched = await reader.searchFiles({ path: root, query: "OUTSIDE-SECRET" });
    expect(searched.matches).toEqual([]);
    const listed = await reader.listFolder({ path: root });
    expect(JSON.stringify(listed.entries)).not.toContain("secret.txt");
    expect(JSON.stringify(listed.entries)).not.toContain("OUTSIDE");
    expect(fs.readFileSync(path.join(outside, "secret.txt"), "utf8")).toBe("OUTSIDE-SECRET");
  });

  it("exposes no write operations", () => {
    const reader = createDriveReader({ root: os.tmpdir() });
    expect(reader.writeFile).toBeUndefined();
    expect(reader.deleteFile).toBeUndefined();
    expect(reader.moveFile).toBeUndefined();
    expect(reader.editFile).toBeUndefined();
    const source = fs.readFileSync(new URL("../services/driveReaderService.js", import.meta.url), "utf8");
    expect(source).not.toMatch(/writeFile|appendFile|unlinkSync|rmSync|mkdirSync|renameSync|truncateSync/);
  });
});
