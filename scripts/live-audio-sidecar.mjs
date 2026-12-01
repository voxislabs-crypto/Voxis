// Starts the local VAD and speech-to-text sidecar for `npm run dev`.
// The process lives outside the repo at X:\live-audio-poc. This script does
// not install it. If port 8765 is already open, the existing process is left
// running and this one waits until dev shuts down.

import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const root = process.env.VOXIS_LIVE_AUDIO_ROOT || "X:\\live-audio-poc";
const python = process.env.VOXIS_LIVE_AUDIO_PYTHON || path.join(root, ".venv", "Scripts", "python.exe");
const script = process.env.VOXIS_LIVE_AUDIO_SCRIPT || path.join(root, "sidecar.py");
const port = Number(process.env.VOXIS_LIVE_AUDIO_PORT || 8765);
const host = "127.0.0.1";

function portOpen() {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const finish = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(400);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

if (!fs.existsSync(python) || !fs.existsSync(script)) {
  console.error(`Live-audio sidecar was not found at ${script}`);
  process.exit(1);
}

if (await portOpen()) {
  console.log(`Live-audio sidecar is already listening on ${host}:${port}`);
  const keepAlive = setInterval(() => {}, 60_000);
  await new Promise((resolve) => {
    const finish = () => {
      clearInterval(keepAlive);
      resolve();
    };
    process.once("SIGINT", finish);
    process.once("SIGTERM", finish);
  });
  process.exit(0);
}

fs.mkdirSync(path.join(root, "tmp"), { recursive: true });

const child = spawn(python, ["-u", script], {
  stdio: "inherit",
  cwd: root,
  env: {
    ...process.env,
    TEMP: path.join(root, "tmp"),
    TMP: path.join(root, "tmp"),
    HF_HOME: process.env.HF_HOME || path.join(root, "models", "hf"),
    HF_HUB_CACHE: process.env.HF_HUB_CACHE || path.join(root, "models", "hf"),
    OMP_NUM_THREADS: process.env.OMP_NUM_THREADS || "4",
    HF_HUB_DISABLE_SYMLINKS_WARNING: "1",
  },
});

let stopping = false;

function stop() {
  if (stopping) {
    return;
  }
  stopping = true;
  if (child.exitCode == null && child.pid) {
    child.kill();
  }
}

process.on("SIGINT", stop);
process.on("SIGTERM", stop);

child.on("exit", (code, signal) => {
  if (stopping) {
    process.exit(0);
  }
  process.exit(code ?? (signal ? 1 : 0));
});
