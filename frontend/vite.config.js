import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

// Bind and proxy over IPv4. "localhost" also resolves to ::1, and a second
// Vite can listen there on 3101 while the API holds 127.0.0.1:3101. Node then
// connects to both and the extra Vite proxies back into itself.
const backendUrl = "http://127.0.0.1:3101";
const clerkMockPath = path.resolve(__dirname, "./src/mocks/clerk.jsx");

export default defineConfig(({ command }) => ({
  plugins: [react()],
  resolve: {
    // Force a single copy of three + R3F packages — prevents
    // "Multiple instances of Three.js" / "Hooks can only be used within Canvas"
    dedupe: [
      "three",
      "@react-three/fiber",
      "@react-three/drei",
      "@react-three/postprocessing",
    ],
    // Local dev uses a mock Clerk provider so the app runs without OAuth setup.
    // Production builds must use the real @clerk/react package for Google sign-in.
    alias:
      command === "serve"
        ? {
            "@clerk/react": clerkMockPath,
          }
        : {},
  },
  server: {
    host: "127.0.0.1",
    port: 3100,
    strictPort: true,
    fs: {
      allow: [path.resolve(__dirname, "..")],
    },
    proxy: {
      "/api/internal": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
        timeout: 900000,
        proxyTimeout: 900000,
      },
      "/api/voxis": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      // Visual memory is mounted on the backend at /api/visual-memory.
      // The generic /api proxy strips the prefix, so give this mount its own
      // entry (like /api/internal and /api/voxis) and forward the path intact.
      "/api/visual-memory": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      "/api": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
      "/health": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      "/me": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      "/users": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      "/memory": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      "/personality": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
        timeout: 900000,
        proxyTimeout: 900000,
        // Multi-sentence Sopro replies are NDJSON on this route. The first
        // sentence must pass through before the rest of the reply is spoken.
        configure: (proxy) => {
          proxy.on("proxyRes", (proxyRes) => {
            const type = String(proxyRes.headers["content-type"] || "");
            if (type.includes("application/x-ndjson")) {
              proxyRes.headers["cache-control"] = "no-cache, no-transform";
              proxyRes.headers["x-accel-buffering"] = "no";
            }
          });
        },
      },
      "/personality-preference": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      "/personalities": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      "/research-profile": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      "/chat": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      // Live call posts here after the wake word, then fetches /voice-audio/:id.
      // Both routes live on the backend. Without these entries Vite answers
      // the POST with an empty 404 and the call shows "Voice turn failed."
      "/voice-turn": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
        timeout: 900000,
        proxyTimeout: 900000,
        // Sentence audio is NDJSON on this same POST. Don't let a proxy cache it
        // into one buffered body before the browser can play the first segment.
        configure: (proxy) => {
          proxy.on("proxyRes", (proxyRes) => {
            const type = String(proxyRes.headers["content-type"] || "");
            if (type.includes("application/x-ndjson")) {
              proxyRes.headers["cache-control"] = "no-cache, no-transform";
              proxyRes.headers["x-accel-buffering"] = "no";
            }
          });
        },
      },
      "/voice-audio": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      // Live-call finals post the utterance wav here for Fish Transcribe 2 Pro.
      "/stt": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
        timeout: 60000,
        proxyTimeout: 60000,
      },
      "/settings": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      "/tts": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
        timeout: 900000,
        proxyTimeout: 900000,
      },
      "/voice-presets": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      "/youtube": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      "/ports.json": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      "/voxis-config.js": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      "/sfx": {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
    },
  },
}));
