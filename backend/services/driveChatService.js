import { createDriveReader, DriveReaderError } from "./driveReaderService.js";
import {
  generateChatCompletionWithTools,
  isToolsUnsupportedError,
} from "./llmService.js";

const MAX_ROUNDS = 3;
const MAX_CALLS = 6;
const MAX_SECTION_CHARS = 20000;
const DRIVE_WORD = /\b(folders?|files?|director(?:y|ies)|projects?|repos?|repositories|codebases?|readmes?|sources?|hard drive|x drive|on x:|x:\\)\b/i;
const DRIVE_LETTER = /(?<![A-Za-z])[A-Za-z]:[\\/]/;
const PATH_PATTERN = /(?<![A-Za-z])[A-Za-z]:\\(?:[^<>:"|?*\r\n]+\\)*[^<>:"|?*\r\n]*?(?=\s+\band\b|\s+[A-Za-z]:\\|[\r\n]|$)/gi;
const PATH_FORWARD = /(?<![A-Za-z])[A-Za-z]:\/(?:[^<>:"|?*\r\n]+\/)*[^<>:"|?*\r\n]*?(?=\s+\band\b|\s+[A-Za-z]:\/|[\r\n]|$)/gi;

export const DRIVE_TOOLS = [
  {
    type: "function",
    function: {
      name: "list_folder",
      description: "List one folder on the X: drive. Secret files and dependency folders are omitted.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          path: {
            type: "string",
            description: "Absolute folder path on X:, for example X:\\\\Voxis. Use X:\\\\ for the drive root.",
          },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_files",
      description: "Search text files under a folder on the X: drive.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          path: {
            type: "string",
            description: "Folder to search. Use X:\\\\ only when the project folder is unknown.",
          },
          query: {
            type: "string",
            description: "Literal text to find. 2 to 120 characters.",
          },
        },
        required: ["path", "query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a bounded text excerpt from one file on the X: drive.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          path: {
            type: "string",
            description: "Absolute file path on X:.",
          },
          startLine: {
            type: "integer",
            description: "1-based line to start from. Omit to start at the beginning.",
          },
        },
        required: ["path"],
      },
    },
  },
];

const ROUTER_INSTRUCTION = [
  "You route read-only lookups on Kai's X: drive.",
  "Tools: list_folder, search_files, read_file. There is no write, delete, move, or edit tool.",
  "Call a tool when the user wants a folder listing, a file search, or the contents of a file on this computer.",
  "Paths must stay on X:\\. Prefer the project folder over the whole drive.",
  "Web addresses are not drive paths. Never call a tool with http://, https://, or a path copied out of a URL.",
  "If the user is not asking about local files or folders, reply with exactly NO_DRIVE and do not call a tool.",
  "Do not answer the user's question yourself.",
].join("\n");

function isWebAddress(value) {
  const text = String(value || "").trim();
  if (!text) return false;
  if (/^https?:\/\//i.test(text)) return true;
  // The last letter of http:// or https:// left in front of a host, as in s://www.example.edu&sz=32.
  return /^[a-z]:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[\\/?#&]|$)/i.test(text);
}

export function messageMayNeedDrive(latest, earlier = "") {
  const current = String(latest || "");
  if (DRIVE_WORD.test(current) || DRIVE_LETTER.test(current)) return true;
  if (!DRIVE_LETTER.test(earlier)) return false;

  // A follow-up may inherit a path only when the user explicitly names the
  // referenced filesystem object. Generic pronouns must not activate routing.
  const namesPriorObject = /\b(?:that|this|the)\s+(?:file|folder|directory|project|repo(?:sitory)?|readme|path)\b/i.test(current);
  const asksAboutPriorObject = /\b(?:what about|what does|what is in|what's in|read|open|list|show|inspect|check|review|summari[sz]e|explain|tell me about|look at|find|search)\b/i.test(current);
  return namesPriorObject && asksAboutPriorObject;
}

function latestUserText(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return String(messages[index].content || "");
  }
  return "";
}

function earlierDialogue(messages) {
  const lines = [];
  for (const message of messages) {
    const role = String(message?.role || "");
    if (role !== "user" && role !== "assistant") continue;
    const text = String(message.content || "").replace(/\s+/g, " ").trim();
    if (text) lines.push(text);
  }
  return lines.slice(0, -1).slice(-4).join("\n");
}

function routerDialogue(messages) {
  const lines = [];
  for (const message of messages) {
    const role = String(message?.role || "");
    if (role !== "user" && role !== "assistant") continue;
    const text = String(message.content || "").replace(/\s+/g, " ").trim().slice(0, 400);
    if (text) lines.push(`${role}: ${text}`);
  }
  return lines.slice(-6).join("\n");
}

function readArgs(call) {
  const raw = call?.function?.arguments;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  if (raw && typeof raw === "object") return raw;
  return {};
}

function publicAccess(action, targetPath, ok) {
  return {
    action,
    path: String(targetPath || ""),
    ok: Boolean(ok),
  };
}

function formatList(result) {
  const lines = [`list ${result.path}`];
  for (const entry of result.entries) {
    const size = entry.kind === "file" && Number.isFinite(entry.bytes) ? ` (${entry.bytes} bytes)` : "";
    lines.push(`${entry.kind} ${entry.name}${size}`);
  }
  if (!result.entries.length) lines.push("(empty)");
  if (result.omitted) lines.push(`Omitted ${result.omitted} hidden or skipped entries.`);
  if (result.truncated) lines.push("Listing truncated.");
  return lines.join("\n");
}

function formatSearch(result) {
  const lines = [`search ${JSON.stringify(result.query)} in ${result.path}`];
  if (!result.matches.length) lines.push("No matches.");
  for (const match of result.matches) {
    lines.push(`${match.path}:${match.line}: ${match.text}`);
  }
  lines.push(`Scanned ${result.scanned} files.`);
  if (result.truncated) lines.push("Search truncated.");
  return lines.join("\n");
}

function formatRead(result) {
  const header = `read ${result.path} lines ${result.startLine}-${result.endLine} of ${result.totalLines}`;
  const note = result.truncated ? "\n[excerpt truncated]" : "";
  return `${header}\n${result.content}${note}`;
}

async function runTool(call, reader) {
  const name = String(call?.function?.name || "").trim();
  const args = readArgs(call);
  const targetPath = typeof args.path === "string" ? args.path : "";
  const action = name === "search_files" ? "search" : name === "read_file" ? "read" : "list";
  if (isWebAddress(targetPath)) {
    return {
      access: null,
      modelText: "That is a web address, not a folder on X:. Do not list it.",
    };
  }
  try {
    if (name === "list_folder") {
      const result = await reader.listFolder({ path: targetPath });
      return { access: publicAccess("list", result.path, true), modelText: formatList(result) };
    }
    if (name === "search_files") {
      const result = await reader.searchFiles({ path: targetPath, query: args.query });
      return { access: publicAccess("search", result.path, true), modelText: formatSearch(result) };
    }
    if (name === "read_file") {
      const result = await reader.readFile({ path: targetPath, startLine: args.startLine });
      return { access: publicAccess("read", result.path, true), modelText: formatRead(result) };
    }
    return {
      access: publicAccess(action, targetPath, false),
      modelText: "That tool is not available.",
    };
  } catch (error) {
    const message = error instanceof DriveReaderError
      ? error.message
      : "That path is not available.";
    return {
      access: publicAccess(action, targetPath, false),
      modelText: `${action} ${targetPath}\n${message}`,
    };
  }
}

function extractPaths(text) {
  const found = [];
  const source = String(text || "");
  for (const pattern of [PATH_PATTERN, PATH_FORWARD]) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) {
      const cleaned = String(match[0] || "").replace(/[),.;]+$/g, "").trim();
      if (cleaned && !isWebAddress(cleaned) && !found.includes(cleaned)) found.push(cleaned);
      if (found.length >= 4) return found;
    }
  }
  return found;
}

function quotedSearch(text) {
  const match = String(text || "").match(/\bsearch(?:\s+for)?\s+["']([^"']{2,120})["']/i);
  return match ? match[1] : "";
}

async function prefetchPaths({ text, reader, onAccess, seen }) {
  const notes = [];
  const accesses = [];
  let paths = extractPaths(text);
  if (!paths.length && /\b(x drive|hard drive|on x:|x:\\)\b/i.test(text)) {
    paths = ["X:\\"];
  }
  for (const target of paths) {
    if (accesses.length >= 4) break;
    const key = target.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    let listed = null;
    try {
      listed = await reader.listFolder({ path: target });
    } catch (error) {
      if (!(error instanceof DriveReaderError) || !/folder|file/i.test(error.message)) {
        const outcome = {
          access: publicAccess("list", target, false),
          modelText: `list ${target}\n${error instanceof DriveReaderError ? error.message : "That path is not available."}`,
        };
        accesses.push(outcome.access);
        notes.push(outcome.modelText);
        onAccess?.(outcome.access);
        continue;
      }
    }
    if (listed) {
      const outcome = { access: publicAccess("list", listed.path, true), modelText: formatList(listed) };
      accesses.push(outcome.access);
      notes.push(outcome.modelText);
      onAccess?.(outcome.access);
      continue;
    }
    try {
      const result = await reader.readFile({ path: target });
      const outcome = { access: publicAccess("read", result.path, true), modelText: formatRead(result) };
      accesses.push(outcome.access);
      notes.push(outcome.modelText);
      onAccess?.(outcome.access);
    } catch (error) {
      const outcome = {
        access: publicAccess("read", target, false),
        modelText: `read ${target}\n${error instanceof DriveReaderError ? error.message : "That path is not available."}`,
      };
      accesses.push(outcome.access);
      notes.push(outcome.modelText);
      onAccess?.(outcome.access);
    }
  }

  const query = quotedSearch(text);
  const searchRoot = paths[0] || "";
  if (query && searchRoot && accesses.length < 4) {
    try {
      const result = await reader.searchFiles({ path: searchRoot, query });
      const outcome = { access: publicAccess("search", result.path, true), modelText: formatSearch(result) };
      accesses.push(outcome.access);
      notes.push(outcome.modelText);
      onAccess?.(outcome.access);
    } catch (error) {
      const outcome = {
        access: publicAccess("search", searchRoot, false),
        modelText: `search ${searchRoot}\n${error instanceof DriveReaderError ? error.message : "That path is not available."}`,
      };
      accesses.push(outcome.access);
      notes.push(outcome.modelText);
      onAccess?.(outcome.access);
    }
  }

  return { notes, accesses };
}

function buildSection(notes) {
  const body = notes.map((note) => String(note || "").trim()).filter(Boolean).join("\n\n");
  if (!body) return "";
  const section = [
    "== LOCAL DRIVE READS ==",
    "Read-only excerpts from the X: drive. Use this text for local files. Do not invent file contents, and do not claim you opened a path that is not listed here. Hidden system, secret, and dependency paths are omitted. You cannot change files. Public websites are not on this drive; web search handles those.",
    body,
  ].join("\n");
  if (section.length <= MAX_SECTION_CHARS) return section;
  return `${section.slice(0, MAX_SECTION_CHARS)}\n[drive excerpts truncated]`;
}

function withDriveSection(messages, section) {
  if (!section) return messages.map((message) => ({ ...message }));
  const next = messages.map((message) => ({ ...message }));
  let index = next.length - 1;
  while (index >= 0 && next[index]?.role !== "user") index -= 1;
  const block = { role: "system", content: section };
  if (index < 0) next.push(block);
  else next.splice(index, 0, block);
  return next;
}

async function defaultComplete({ messages, tools }) {
  return generateChatCompletionWithTools(messages, {
    tools,
    temperature: 0.1,
    maxTokens: 700,
  });
}

export async function collectPersonaDriveContext({
  messages = [],
  mode = "normal",
  complete = defaultComplete,
  reader = null,
  onAccess = null,
} = {}) {
  const sourceMessages = Array.isArray(messages) ? messages : [];
  if (String(mode || "").toLowerCase() === "kids") {
    return { messages: sourceMessages, accesses: [], section: "" };
  }

  const latest = latestUserText(sourceMessages);
  if (!messageMayNeedDrive(latest, earlierDialogue(sourceMessages))) {
    return { messages: sourceMessages, accesses: [], section: "" };
  }

  const activeReader = reader || createDriveReader();
  const working = [
    { role: "system", content: ROUTER_INSTRUCTION },
    { role: "user", content: routerDialogue(sourceMessages) },
  ];
  const notes = [];
  const accesses = [];
  const seen = new Set();
  let toolsUnsupported = false;

  for (let round = 0; round < MAX_ROUNDS && accesses.length < MAX_CALLS; round += 1) {
    let result;
    try {
      result = await complete({ messages: working, tools: DRIVE_TOOLS });
    } catch (error) {
      if (isToolsUnsupportedError(error) || notes.length) {
        toolsUnsupported = isToolsUnsupportedError(error);
        break;
      }
      throw error;
    }

    const calls = Array.isArray(result?.toolCalls) ? result.toolCalls : [];
    if (!calls.length) break;
    working.push({
      role: "assistant",
      content: result.reply || "",
      tool_calls: calls,
    });
    for (const call of calls) {
      if (accesses.length >= MAX_CALLS) break;
      const outcome = await runTool(call, activeReader);
      if (outcome.access) {
        accesses.push(outcome.access);
        notes.push(outcome.modelText);
        seen.add(String(outcome.access.path || "").toLowerCase());
        onAccess?.(outcome.access);
      }
      working.push({
        role: "tool",
        tool_call_id: String(call.id || `call_${accesses.length}`),
        content: outcome.modelText,
      });
    }
  }

  if (!notes.length) {
    const prefetched = await prefetchPaths({
      text: `${earlierDialogue(sourceMessages)}\n${latest}`,
      reader: activeReader,
      onAccess,
      seen,
    });
    notes.push(...prefetched.notes);
    accesses.push(...prefetched.accesses);
    if (toolsUnsupported && !notes.length) {
      notes.push("Drive tools are unavailable on the current model, and no X: path was named.");
    }
  }

  const section = buildSection(notes);
  return {
    messages: withDriveSection(sourceMessages, section),
    accesses,
    section,
  };
}
