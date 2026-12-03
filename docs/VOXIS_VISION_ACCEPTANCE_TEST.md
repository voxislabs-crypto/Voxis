# Voxis Vision — Manual Acceptance Test

**Date:** 2026-11-30
**Scope:** Voxis Vision subsystem (camera, motion detection, frame capture, multimodal chat)
**Environment:** Browser with webcam, HTTPS or localhost, supported browser (Chrome/Edge/Firefox)

## Setup

- [ ] Backend running (`npm run dev --workspace backend`), frontend running (`npm run dev --workspace frontend`).
- [ ] At least one personality selected in chat.
- [ ] LLM provider configured that supports multimodal (image) input (or text-only fallback acceptable).
- [ ] Browser camera permission available.

## Tests

| # | Test | Steps | Expected | Pass/Fail |
|---|---|---|---|---|
| 1 | Camera permission prompt | Click "Arm"/start camera. | Browser prompts for camera permission. | |
| 2 | Camera permission denied | Deny permission. | Clear error message; camera state "error"; no crash. | |
| 3 | Camera activation (allowed) | Allow permission. | Video preview appears; state "ARMED"; "Camera armed" event logged. | |
| 4 | Motion detection (no chat trigger) | Move in front of camera; do not send chat. | State transitions to "ACTIVE"; "Motion detected locally" event; frames captured; no AI response triggered. | |
| 5 | Frame capture | Move to trigger motion. | "Frame captured · N/3 retained" events; retained frame count ≤3. | |
| 6 | Send image context | Type a message and send while frames retained. | Chat request includes visionFrames; AI reply references visible content; `visionFramesAttached: true` in debug. | |
| 7 | Text-only regression | Send a message with no frames (camera off). | Normal text chat; no vision context; `visionFramesAttached: false`. | |
| 8 | Frame expiration | Wait 45s after capture without sending. | Frames pruned; "Visual context available" no longer; send yields text-only. | |
| 9 | Clear frames | Click "clear frames" (if available) or wait. | Retained frames cleared; event "Retained frames cleared"; subsequent send is text-only. | |
| 10 | Camera disconnect | Disconnect/revoke camera mid-session. | "Camera disconnected" event; error message; state "error"; frames cleared. | |
| 11 | Camera stopping | Click stop. | Tracks stopped; preview cleared; state "off"; "Camera stopped" event. | |
| 12 | HUD behavior | Drag and resize HUD. | HUD moves/resizes within viewport; no layout breakage of chat. | |
| 13 | Recovery | After error, click arm again. | Camera re-arms successfully. | |
| 14 | Provider compatibility | Use a text-only LLM provider with frames attached. | Request fails gracefully or provider ignores images; text-only chat still works. | |
| 15 | Persona switch | Switch personality while camera armed. | Camera stops; frames cleared; events cleared. | |
| 16 | Unmount cleanup | Navigate away while camera armed. | No console errors; camera track stops (check browser camera indicator). | |

## Pass/Fail summary

- Total tests: 16
- Passed: ___
- Failed: ___
- Blocked (hardware unavailable): ___

## Notes

- Tests 2, 10 require manual camera permission/deny and physical disconnect.
- Test 14 requires a text-only provider configuration.
- Automated coverage: `backend/tests/visionInputService.test.js` (6 tests) covers frame validation, limits, multimodal construction, empty/undefined handling.
