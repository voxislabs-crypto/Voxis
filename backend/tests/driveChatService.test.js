import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "vitest";

import { collectPersonaDriveContext, messageMayNeedDrive } from "../services/driveChatService.js";
import { createDriveReader } from "../services/driveReaderService.js";

const cleanups = [];

afterEach(() => {
  while (cleanups.length) cleanups.pop()();
});

function makeRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "voxis-drive-chat-"));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "Almanac"));
  fs.writeFileSync(path.join(root, "Almanac", "README.md"), "portal-free readme\n");
  fs.writeFileSync(path.join(root, ".env"), "API_KEY=\"super-secret-value\"\n");
  return root;
}

describe("drive chat context", () => {
  it("notices file and path questions and ignores ordinary chat", () => {
    expect(messageMayNeedDrive("hey how are you")).toBe(false);
    expect(messageMayNeedDrive("look at the readme in X:\\Almanac")).toBe(true);
    expect(messageMayNeedDrive("what does that file say", "user: X:\\Almanac\\README.md")).toBe(true);
  });

  it("runs tool calls and puts the excerpt in front of the user message", async () => {
    const root = makeRoot();
    const reader = createDriveReader({ root });
    const seen = [];
    const result = await collectPersonaDriveContext({
      mode: "normal",
      reader,
      messages: [
        { role: "system", content: "persona" },
        { role: "user", content: `read the file ${path.join(root, "Almanac", "README.md")}` },
      ],
      onAccess(access) {
        seen.push(access);
      },
      async complete({ messages }) {
        const alreadyRan = messages.some((message) => message.role === "tool");
        if (alreadyRan) return { reply: "NO_DRIVE", toolCalls: [] };
        return {
          reply: "",
          toolCalls: [
            {
              id: "call_1",
              type: "function",
              function: {
                name: "read_file",
                arguments: JSON.stringify({ path: path.join(root, "Almanac", "README.md") }),
              },
            },
          ],
        };
      },
    });

    expect(seen).toEqual([
      expect.objectContaining({ action: "read", ok: true }),
    ]);
    expect(result.section).toContain("portal-free readme");
    expect(result.messages.at(-2).role).toBe("system");
    expect(result.messages.at(-2).content).toContain("portal-free readme");
    expect(result.messages.at(-1).role).toBe("user");
    expect(JSON.stringify(result.accesses)).not.toContain("portal-free readme");
  });

  it("does not call the model in kids mode", async () => {
    let called = false;
    const result = await collectPersonaDriveContext({
      mode: "kids",
      messages: [{ role: "user", content: "read X:\\Voxis\\README.md" }],
      complete() {
        called = true;
        return { reply: "", toolCalls: [] };
      },
    });
    expect(called).toBe(false);
    expect(result.accesses).toEqual([]);
    expect(result.section).toBe("");
  });

  it("prefetches a named path when tools are unsupported and still refuses secrets", async () => {
    const root = makeRoot();
    const reader = createDriveReader({ root });
    const result = await collectPersonaDriveContext({
      mode: "normal",
      reader,
      messages: [
        { role: "user", content: `please read ${path.join(root, "Almanac", "README.md")} and ${path.join(root, ".env")}` },
      ],
      complete() {
        const error = new Error("tools unsupported");
        error.toolsUnsupported = true;
        throw error;
      },
    });

    expect(result.section).toContain("portal-free readme");
    expect(result.section).not.toContain("super-secret-value");
    expect(result.accesses.some((access) => access.ok === false)).toBe(true);
  });

  it("keeps spaces that belong to a path", async () => {
    const root = makeRoot();
    fs.mkdirSync(path.join(root, "mcp portals"));
    fs.writeFileSync(path.join(root, "mcp portals", "README.md"), "spaced portal\n");
    const target = path.join(root, "mcp portals", "README.md");
    const result = await collectPersonaDriveContext({
      mode: "normal",
      reader: createDriveReader({ root }),
      messages: [{ role: "user", content: `read ${target} and tell me what it says` }],
      complete() {
        const error = new Error("tools unsupported");
        error.toolsUnsupported = true;
        throw error;
      },
    });
    expect(result.section).toContain("spaced portal");
    expect(result.section).not.toContain("tell me what it says");
  });

  it("is wired into persona chat and the chat window", () => {
    const chat = fs.readFileSync(new URL("../controllers/chatController.js", import.meta.url), "utf8");
    const app = fs.readFileSync(new URL("../../frontend/src/App.jsx", import.meta.url), "utf8");
    const windowSource = fs.readFileSync(new URL("../../frontend/src/components/ChatWindow.jsx", import.meta.url), "utf8");
    expect(chat).toContain("collectPersonaDriveContext");
    expect(chat).toContain("driveReads");
    expect(app).toContain('type === "drive"');
    expect(windowSource).toContain("DriveReadList");
    expect(windowSource).toContain("liveDriveReads");
  });
});
