import { execSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";

function resolveCommand(command) {
  try {
    const whichCmd = process.platform === "win32" ? "where" : "which";
    return execSync(`${whichCmd} ${command}`, { encoding: "utf8" })
      .split(/\r?\n/)
      .map((entry) => entry.trim())
      .find(Boolean) || command;
  } catch {
    return command;
  }
}

/**
 * Resolve yt-dlp as an executable plus argument prefix.
 * On Windows, prefer the Python launcher so PATH ordering cannot select an
 * obsolete Python 3.10 shim ahead of the current supported Python runtime.
 * PROSODY_YTDLP_COMMAND remains available for an explicit executable override.
 */
export function getYtDlpInvocation() {
  const configured = String(process.env.PROSODY_YTDLP_COMMAND || "").trim();
  if (configured) {
    return { command: configured, argsPrefix: [] };
  }

  if (process.platform === "win32") {
    return {
      command: resolveCommand("py"),
      argsPrefix: [
        `-${String(process.env.PROSODY_YTDLP_PYTHON_VERSION || "3.12").trim()}`,
        "-m",
        "yt_dlp",
      ],
    };
  }

  const localBinary = path.join(os.homedir(), ".local", "bin", "yt-dlp");
  if (existsSync(localBinary)) {
    return { command: localBinary, argsPrefix: [] };
  }

  return { command: resolveCommand("yt-dlp"), argsPrefix: [] };
}
