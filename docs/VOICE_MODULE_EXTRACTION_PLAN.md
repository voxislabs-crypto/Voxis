# Voxis Voice Module Extraction — Groundwork Plan

Status: architecture groundwork only; no existing code changed.

## Objective
Extract the live-call/phone voice transport and lifecycle from the tightly coupled chat UI into a dedicated module through a reversible adapter seam. Preserve normal chat, brain orchestration, persona and expressive TTS behavior.

## Current verified shape
- Frontend live-call UI/lifecycle is embedded in frontend/src/components/ChatWindow.jsx.
- frontend/src/voice contains speechPlaybackQueue.js and SFX scheduling/text utilities; this is a separate existing voice-support area, not yet the complete phone subsystem.
- backend/services/livekitVoiceSession.js is the browser/session turn-state contract and is not itself a LiveKit media transport.
- backend/controllers/voiceTurnController.js bridges transcript to internalChatHandler and TTS/audio storage.
- backend/services/voiceAudioStore.js stores temporary audio clips.
- backend/services/sttService.js provides transcription service logic.
- backend/services/ttsService.js is foundational and should be treated as protected.
- docs/VOICE_LIVE_CALL_AUDIT.md is the key baseline audit and already describes a recommended replacement boundary.
- voice-services contains separate Python voice services (Piper/RVC); they should not be moved as part of this extraction.

## Boundary and ownership
Chat/brain owns: conversation identity, durable chat persistence, context, orchestration, response generation.
Voice module owns: capture lifecycle, VAD/endpointing, transcript assembly, turn state, interruption/cancellation, playback lifecycle, voice transport and cleanup.
Adapter owns: translation between voice events/commands and the existing brain turn API.

## Proposed target
frontend/src/voice/live-call/
  index.js
  VoiceSessionCoordinator.js
  CaptureAdapter.js
  PlaybackAdapter.js
  BrainTurnAdapter.js
  events.js
  state.js
  config.js

Keep the existing frontend/src/voice utilities where they are initially; import them through compatibility boundaries instead of relocating them.

Backend changes are initially additive and limited to the phone endpoint/service boundary if needed. Do not extract or rewrite foundational TTS, mood, prosody, persona, memory, or normal-chat orchestration.

## Migration stages
0. Baseline: snapshot current behavior, identify all ChatWindow phone-specific dependencies, create characterization tests and a manual regression checklist.
1. Seam: introduce an adapter/interface in the existing ChatWindow integration. The current implementation remains the implementation behind it.
2. Shadow/observe: route state and events through the adapter without changing behavior. Compare event order, transcript, session messages, playback and teardown.
3. Extract coordinator: move phone session state machine and transcript/endpoint logic into the new module; ChatWindow becomes UI wiring.
4. Extract capture and playback lifecycle: separate microphone recognition, playback, interruption and cancellation responsibilities. Keep provider APIs unchanged.
5. Validate: automated tests, browser regression, normal-chat regression, race/teardown testing and rollback rehearsal.
6. Cutover: switch default integration only after parity; retain the old path as a clearly marked fallback during a defined stabilization period.
7. Cleanup: remove legacy code only after explicit review; prefer deletion over indefinitely commented-out blocks once rollback is no longer needed, with Git history providing archival protection.

## Non-negotiable invariants
- No change to durable chat persistence or identity scope in this work.
- No changes to foundational TTS/provider routing, speech director, prosody, mood, persona/voice profile schemas, voice-clone assets or service implementations.
- Keep message and event contracts compatible until parity is demonstrated.
- Microphone/audio teardown must be race-safe and idempotent.
- Interruption must cancel or invalidate active generation/playback safely; prevent stale completions from reviving a stopped session.
- Explicit echo/self-audio safeguards are required before enabling continuous capture during assistant playback.
- Rollback remains one switch/adapter selection away during staged migration.

## Test matrix
- State transitions and event order.
- Wake phrase and transcript accumulation/endpoint timing.
- Empty, malformed, oversized and duplicate transcript handling.
- Assistant playback; caller interruption; false-interruption recovery.
- Cancellation and teardown under delayed STT/TTS/HTTP completion.
- Repeated start/stop and reconnect.
- Audio resource/object URL cleanup.
- Normal text-chat behavior and shared brain/persistence regression.
- Persona/voice profile routing and TTS response shape regression.
- Browser microphone permission denial and unsupported-browser paths.

## Recommended first coding task
Create a dependency map and characterization test plan for ChatWindow.jsx, liveCallHearing, live-call session creation, /voice-turn endpoint, audio playback, and teardown. Then implement only the adapter seam and test that the original path still works. No source extraction in the first change.

## Decision record
The existing docs/VOICE_LIVE_CALL_AUDIT.md should remain the baseline audit. This plan is additive and intentionally narrower than a redesign. OpenCode can execute the small, test-driven coding steps after the dependency map and seam design are reviewed.
