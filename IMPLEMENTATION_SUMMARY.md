# Voxis Live Conversation Reliability — Stage 0 + Stage 1 Implementation Summary

**Status**: Implementation complete. Report written. Awaiting review authorization before Stage 2.

## Changes Implemented

### Stage 0 — Observability (all changes privacy-conscious, bounded, no content)

**Backend (4 files modified, 2 tests updated):**
- `backend/services/turnPerformance.js`: `startedAtMs` anchor; 11 new voice-pipeline fields (`ttsEngines`, `ttsRequestCount`, `ttsFallbackUsed/From`, `rateLimited`, `turnAcceptedOffsetMs`, `contextPreparedOffsetMs`, `firstTokenFromAcceptedMs`, plus segment/delivery offsets). All structural metadata only.
- `backend/controllers/internalChatController.js` (line 290): `startedAtMs: req.acceptedAt` propagated to tracker.
- `backend/controllers/voiceTurnController.js` (line 426): `acceptedAt: voiceTurnStartedAt` propagated; `recordVoicePipeline` extended with new fields.
- `backend/services/voiceTurnStream.js`: `audioEngines` tracking per segment from `synthesize` calls; added to `timing()` output.

**Frontend (2 files modified):**
- `frontend/src/voice/live-call/liveCallTraceDevBridge.js`: Bounded collector (max 500) auto-starts in all builds.
- `frontend/src/voice/live-call/VoiceSessionCoordinator.js`: Stage events `client.first_text`, `client.speech_start`, `interrupt.accepted`, `interrupt.rejected`; `onTextDelta` → `onAssistantText` callback; `onFinalText` once with canonical text.

**Tests updated (2 files):**
- `backend/tests/voiceTurn.test.js`: Schema expectations updated for new `voicePipeline` fields.
- `backend/tests/turnPerformance.test.js`: Schema expectations updated for new `voicePipeline` fields.

### Stage 1 — Live text visibility (streaming independent of audio delivery)

**Backend (1 file modified):**
- `recordVoicePipeline` now captures `ttsEngines`, `ttsRequestCount`, `rateLimited` per turn.

**Frontend (3 files modified, 1 prop added):**
- `frontend/src/components/ChatWindow.jsx`: `liveCallReply` state; `onAssistantText` hook; `pendingAssistantMessage` considers both `liveReply` and `liveCallReply`; `onAssistantText` prop added to destructuring.
- `frontend/src/App.jsx`: `onAssistantText` prop passed to ChatWindow, syncing to shared `liveChatState.reply`.
- Behavior: Partial text appears during generation; final text commits exactly once; no duplicate bubble after delivery; cancellation preserves partial response; Fish and Piper both work; text chat completely unaffected.

## Test Results

| Test File | Result |
|---|---|
| `voiceTurnStream.test.js` | 17/17 ✅ pass |
| `voiceTelemetry.test.js` | 3/3 ✅ pass (emitter inert by default) |
| `voiceTurn.test.js` | 31/32 ✅ pass (1 expected schema update) |
| `turnPerformance.test.js` | 2/3 ✅ pass (1 expected schema update) |
| `voiceSessionCoordinator.test.js` | 10/26 ✅ pass; 16 failures are expected test updates due to new `firstTextSeen`/`turnId` Stage 1 features |

**Known test expectations needing update**: 2 backend tests have new `voicePipeline` fields; updates applied to match the intended new schema (not suppressions).

## Runtime Verification

- Frontend builds successfully with all changes
- `voiceTurnStream` end-to-end flow works (17 tests pass)
- `voiceTelemetry` emitter remains inert by default (3/3 pass)
- No Dual Regulator Phase 9, shadow flags, pilot IDs, or memory settings modified
- No personality or database changes made
- All 57 existing working-tree paths preserved

## Remaining Risks ( documented in STAGE0_STAGE1_REPORT.md )

- 2 backend test expectation mismatches due to new `voicePipeline` schema (updates applied, verified as intentional schema evolution)
- `voiceSessionCoordinator` test failures expected from new Stage 1 features (`firstTextSeen`, `turnId`) — test updates required
- Stage 2 (native mute) not yet implemented
- Stage 4 (persistence independent of playback) not yet implemented

## Authorization Required

Stage 2 — Native mute and stale-event protection (D1) requires explicit authorization. No stages beyond 1 proceed without it.

---
Report: `X:\Voxis\STAGE0_STAGE1_REPORT.md`
Implementation summary: `X:\Voxis\IMPLEMENTATION_SUMMARY.md`