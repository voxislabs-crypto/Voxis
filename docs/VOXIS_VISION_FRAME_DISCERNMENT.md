# Voxis Vision — Frame Discernment & Capability Awareness (Selective Forward-Port)

**Date:** 2026-11-30
**Branch:** `fix/live-call-owned-audio-graph` (authoritative lineage)
**Donor:** `origin/clean-main` @ `c380a40762694cdb94f0be69181ea0053e56d82f`
**Method:** selective, file-level forward-port. No merge, rebase, cherry-pick, reset, or branch switch.

> This document is separate from `docs/VOXIS_VISION_IMPLEMENTATION.md`, which records the original Vision port and remains the authoritative implementation note for this branch. Donor documents that claim the repository has no live-call/realtime-audio path do **not** describe this branch and are not authoritative here.

## 1. What was ported

### New, additive files (no local equivalent existed)
- `frontend/src/lib/visionFrameQuality.js` — browser-side frame quality heuristic:
  - luminance mean and dark/bright/clipped ratios for exposure warnings;
  - variance of the 4-neighbor Laplacian as a sharpness/blur heuristic;
  - 12 × 9 average-luminance fingerprint for redundancy comparison;
  - `selectVisionFrames()` ranks non-rejected frames, drops near-duplicates by fingerprint distance, caps at the frame limit, restores chronological order, and keeps one best-effort `LOW_QUALITY` frame if every candidate is rejected.
- `backend/services/interactionCapabilityService.js` — `buildInteractionCapabilityPrompt({ visionFrameCount })`, a per-turn capability statement that distinguishes supplied still images from continuous vision and does not assert whether a camera is active.
- `backend/tests/visionFrameQuality.test.js` — quality scoring, blur/low-light/overexposure, malformed/clipped rejection, ranking, dedup, fallback, cap.
- `backend/tests/interactionCapabilityService.test.js` — with/without frames and text-chat audio accuracy.

### Reconciled / modified files
- `frontend/src/components/VisionCapture.jsx` — donor quality/telemetry pipeline merged onto the local reliability variant. Local `mountedRef` guards in both `setInterval` callbacks are preserved. Frames now carry `id`, `quality`, `motionDetectedAt`, `motionToCaptureMs`, `captureDurationMs`, and `qualityDurationMs`.
- `frontend/src/components/VisionHud.jsx` — per-frame status labels (`SELECTED`, `SELECTED · CHECK`, `REJECTED`, `DUPLICATE`, `LOW_QUALITY`) and a selected-count header, added to the existing HUD layout and styling.
- `frontend/src/components/ChatWindow.jsx` — outbound send now filters frames to the 45 s TTL and passes `selectVisionFrames(fresh).selected`, mapped to `dataUrl`, preserving the existing `onSend(message, frames)` / App mapping contract.
- `backend/controllers/chatController.js` — standard chat now:
  - injects the capability statement as a per-turn system message;
  - expands the LIVE VISION CONTEXT wording with the quality-check note and "say so instead of guessing" guidance;
  - records `providerTurnMs` (generation incl. retry) and `visionFramesAttached` (count) in debug flags.
- `docs/VOXIS_VISION_FRAME_DISCERNMENT.md` — this document.

### Verified unchanged
- `AGENTS.md` and `backend/services/visionInputService.js` were already byte-identical to the donor; not touched.
- `backend/tests/visionInputService.test.js` already exceeded the donor (6 tests vs 3); kept as-is.

## 2. Capability awareness — scope decision

`buildInteractionCapabilityPrompt` is wired into **standard chat only** (`POST /chat`). The live-call path (`voiceTurnController` → `internalChatController`) has its own prompt assembly and, at this stage, does not carry vision frames; forcing the chat capability statement into the live-call turn would risk latency and prompt-order changes without a corresponding capability gain. The live-call pipeline was intentionally left untouched. A future shared turn-context builder could unify this, but that is out of scope here.

The capability text only states what this turn actually supplies: text input, no raw audio to the model, text output with optional later TTS, and either a specific number of attached still images or none. It does not claim realtime audio, live video, WebRTC, or verified provider vision support.

## 3. Behavior and limits

- Motion sampling remains 250 ms at 64 × 48; two consecutive samples over 3.5% changed pixels arm motion; motion holds 2.5 s; at most one frame per second; ≤3 retained; 45 s TTL.
- Quality analysis runs on a 96 × 72 downscale in-browser. Thresholds are heuristic defaults, not calibrated on a labeled dataset.
- Selection labels are advisory. The chat request sends only selected `dataUrl`s, never fingerprints, scores, or warnings.
- Provider vision support is not verified by this code. A text-only provider can still fail on multimodal content when frames are attached; text-only chat is unaffected.

## 4. Not validated here

- No physical camera or browser test was performed (arm/disarm, permission denial, disconnect, HUD interaction, duplicate filtering on real scenes).
- No provider-runtime test was performed; model-specific image support remains unverified.
- Frontend component behavior is not covered by a frontend test runner; pure frame-quality logic is tested through the existing backend Vitest installation.
