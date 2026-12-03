# Voxis Vision — Implementation Notes

**Date:** 2026-11-30
**Status:** Adopted into `fix/live-call-owned-audio-graph` (not committed/pushed; working-tree changes only)
**Source lineage:** `origin/clean-main` (`0cafcae75`) — selective port, NOT a merge

## 1. What was adopted

New files (copied from `origin/clean-main`, converted to UTF-8):
- `backend/services/visionInputService.js` — `validateVisionFrames`, `buildVisionUserContent`
- `backend/tests/visionInputService.test.js` — 3 unit tests
- `frontend/src/components/VisionCapture.jsx` — camera + motion detection + frame capture
- `frontend/src/components/VisionHud.jsx` — draggable/resizable HUD overlay
- `AGENTS.md` — project instructions

Modified tracked files:
- `backend/controllers/chatController.js` — Vision integration (imports, validation, system prompt, multimodal content, memory-skip, debug flags, response flag, generateReplyWithRecovery param + retry path)
- `frontend/src/App.jsx` — `handleSendMessage(message, visionFrames)` + `visionFrames` in request body
- `frontend/src/components/ChatWindow.jsx` — `visionFrames` state, VisionCapture import + render, pass frames on send + clear

## 2. Architecture & data flow

1. User clicks "arm" in VisionCapture → `getUserMedia` → stream attached to `<video>`.
2. A 250 ms interval samples 64×48 luma; motion detected when ≥3.5% of pixels change by >24 across 2 consecutive samples; motion held for 2.5 s.
3. On motion, a JPEG frame (≤640 px wide, quality 0.5) is captured every 1 s, retained up to 3 frames, expiring after 45 s.
4. Frames are `{ dataUrl, capturedAt }` in frontend state; on send, `dataUrl` strings are extracted and POSTed as `visionFrames` (array of JPEG data URLs).
5. Backend `validateVisionFrames` enforces: ≤3 frames, JPEG data URLs only, ≤450 KB each, ≤1 MB total, base64 length multiple of 4.
6. If valid and non-empty: a "LIVE VISION CONTEXT" system prompt is injected; the user message becomes multimodal (`{type:"text"}` + `{type:"image_url"}` parts via `buildVisionUserContent`).
7. Memory extraction (personality + user) is skipped when vision frames are attached (`memoryExtractionSkippedForVision`).
8. `visionFramesAttached` and `visionCorrectionSaved` are reported in debug/response payload.
9. Rate-limit retry path re-applies vision frames to the retry user message.

## 3. Camera lifecycle

- Explicit user-controlled start/stop (`startCamera` / `stopCamera`).
- Permission errors surfaced via `error` state.
- Camera track `ended` event triggers disconnect handling.
- Unmount cleanup stops all tracks.
- Persona change resets camera + frames + events.
- Frame TTL (45 s) enforced both in capture loop and a 5 s cleanup interval.

## 4. Motion detection behavior

- Detection resolution: 64×48.
- Threshold: 3.5% of pixels with luma delta >24.
- Requires 2 consecutive motion samples to arm motion-hold (2.5 s).
- Motion detection alone does NOT trigger an AI response; frames are only attached when the user sends a chat message.

## 5. Frame retention

- Max 3 frames, 1 s capture interval, 45 s TTL, 450 KB/frame, 1 MB total.
- Auto-pruned on TTL expiry.
- Manual clear via "Retained frames cleared" event.
- Cleared on send (`setVisionFrames([])`).

## 6. Provider behavior

- Multimodal content uses OpenAI-style `image_url` parts (`buildVisionUserContent`).
- If the configured LLM provider does not support vision, the request may fail; text-only chat (empty `visionFrames`) is unaffected.
- No new dependencies added.

## 7. Limitations

- `saveVisionCorrection` persistence is NOT implemented (gated/validated only; `visionCorrectionSaved` flag returned). Deferred per plan.
- No hardware/camera session was tested in this environment (only build + unit tests).
- Vision frames are ephemeral (not persisted to DB).
- Frontend bundle size unchanged significantly; VisionHud is large (~31 KB) but bundled.

## 8. Testing results

- `backend/tests/visionInputService.test.js`: 3/3 passed.
- Backend full suite: 632 passed, 1 failed (`userContextTurn.test.js` — pre-existing failure unrelated to Vision; tests source pattern `promptOptions.userContext = userContext` not present in `internalChatController.js`).
- `node --check backend/controllers/chatController.js`: passed.
- Frontend production build: succeeded (✓ built in 1.91s, 164 modules).
- `git diff --check`: clean (no whitespace errors).

## 9. Known risks

- Integration into heavily-modified `chatController.js` and `ChatWindow.jsx` requires care on future merges.
- `VisionHud.jsx` is large (~30 KB) — consider code-splitting if bundle size becomes a concern.
- Camera permission UX depends on browser/HTTPS/localhost.
- Multimodal provider support must be verified per deployment.

## 10. Deferred functionality

- `saveVisionCorrection` persistence (validation + flag only).
- Voxis Vision Cyberpunk HUD.png asset (not wired; deferred).
- Auto-arm camera on motion beyond manual "arm" (current: manual arm required).

## 11. Git status

- Branch: `fix/live-call-owned-audio-graph`
- HEAD: `b39f1cf52` (unchanged; no commit made during implementation)
- Tracked changes: `backend/controllers/chatController.js`, `frontend/src/App.jsx`, `frontend/src/components/ChatWindow.jsx`
- New untracked files: `AGENTS.md`, `backend/services/visionInputService.js`, `backend/tests/visionInputService.test.js`, `frontend/src/components/VisionCapture.jsx`, `frontend/src/components/VisionHud.jsx`, `docs/VOXIS_VISION_IMPLEMENTATION.md`
- No merge/rebase/cherry-pick/reset performed.
