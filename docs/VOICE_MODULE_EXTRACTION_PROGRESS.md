# Voice Extraction Progress Log

## Step 1 — Additive brain adapter prototype (2026-11-19)

- Created `frontend/src/voice/live-call/phoneBrainAdapter.js` as a narrow, injectable adapter around the current live-call brain-turn contract.
- Adapter accepts authenticated fetch, a personality-ID getter, and a user-turn bookkeeping callback.
- Preserves the existing endpoint, payload shape, HTTP error handling, audio retrieval, and object-URL conversion.
- Added standalone tests covering payload, audio conversion, endpoint failure, audio retrieval failure, and auth-fetch validation.
- User ran tests: 5 passed, 0 failed.

## Step 2 — Adapter wired into live-call path (2026-11-19)

- `frontend/src/components/ChatWindow.jsx` now imports and uses `createPhoneBrainAdapter` for the existing session turn callback.
- Only the adapter import and inline turn callback replacement were changed in this splice.
- User reports `npm run build` succeeded (155 modules transformed); only Vite/esbuild deprecation and chunk-size warnings.
- User reports `git diff --check` was clean.
- The user committed this checkpoint before proceeding.
- No protected expressive-voice foundation files were changed.

## Step 3 — Live-call coordinator extraction (2026-11-19)

- Moved the live-call turn contract implementation from `backend/services/livekitVoiceSession.js` into `frontend/src/voice/live-call/VoiceSessionCoordinator.js` as a verbatim, behavior-preserving move (no logic edits).
- Extraction boundary: turn policy defaults, wake/alias helpers, the hearing accumulator, `createLiveKitVoiceSession`, and `runLiveKitPhoneScript` moved together; capture and playback lifecycle code was not part of this move and stays where it was.
- Compatibility handling: `backend/services/livekitVoiceSession.js` is now a thin re-export shim (`export * from "../../frontend/src/voice/live-call/VoiceSessionCoordinator.js"`), so backend-side imports and the existing session tests keep working without duplication.
- `frontend/src/components/ChatWindow.jsx` now imports the hearing + session from `../voice/live-call/VoiceSessionCoordinator.js`; the phone brain adapter integration was not touched.
- Added `frontend/src/voice/live-call/__tests__/voiceSessionCoordinator.test.js` (node:test with injected fake timers) covering wake-gated endpoint commit, hold/release input, stop cancellation, and the policy contract.

## Step 4 — Live-call CaptureAdapter extraction (2026-11-19)

- Extracted the phone SpeechRecognition lifecycle from `frontend/src/components/ChatWindow.jsx` into `frontend/src/voice/live-call/CaptureAdapter.js` via `createLiveCallCaptureAdapter`.
- Adapter owns: recognition instance creation/start/abort/stop, `onresult`/`onerror`/`onend` handlers, restart timer (50ms), held/paused lifecycle flags, and disposal.
- Adapter receives injected dependencies: transcript callback, error callback, status callback, `active` getter, `playing` getter, hearing getter, timer hooks. It does not own turn policy, endpoint logic, brain turns, or playback audio.
- `ChatWindow.jsx` now constructs the adapter per live-call session and delegates capture control (`start`/`stop`/`hold`/`release`/`dispose`) to it. Coordinator phase handlers (`holdInput`/`releaseInput`) and playback-state refs remain with ChatWindow/coordinator.

## Step 5 — Live-call PlaybackAdapter extraction (2026-11-19)

- Extracted the phone live-call playback orchestration from `frontend/src/components/ChatWindow.jsx` into `frontend/src/voice/live-call/PlaybackAdapter.js` via `createLiveCallPlaybackAdapter`.
- Adapter owns: phone playback token, playing flag, play/pause orchestration via injected shared element, playback-end notification, play-error handling, interruption, stop, and disposal.
- Adapter receives injected dependencies: shared audio element getter, `setAudioUrl`, playback-rate getter, `onPlaybackEnded`, `onPlaybackError`, frame scheduler. It does not own the shared HTMLAudioElement, ordinary queue, SFX scheduling, TTS generation, brain-turn execution, or coordinator policy.
- `ChatWindow.jsx` now constructs the playback adapter per live-call session and delegates playback control to it; the shared `<audio id="voxis-audio-player">` element JSX/ref, playback ticket/generation validation, SFX scheduling, UI state, and cleanup ordering remain in ChatWindow.

## Step 6 — Live-call latency instrumentation (2026-11-19)

- Added `frontend/src/voice/live-call/voiceTelemetry.js`: minimal in-memory stage emitter (inert by default, failure-isolated, monotonic clock helper).
- Instrumented frontend stages: `turn.accepted` (coordinator commit boundary), `brain_turn.start` / `audio_retrieval` / `brain_turn.end` (phone brain adapter), `playback.start` / `playback.play` / `playback.end` (playback adapter).
- Instrumented backend stages: `llm` (via optional `llmTiming` callback), `internal_chat`, `tts`, `audio_store`, `voice_turn` (voice turn controller).
- Correlation: opaque turn id created per committed turn, propagated coordinator → brain adapter → backend request metadata → stage events; playback stages receive turn id at start.
- Added `docs/VOICE_LATENCY_BASELINE.md` documenting event contract, correlation, clock domains, privacy boundaries, enablement, known gaps.
- Tests added/updated: voiceTelemetry (3), coordinator turn.accepted (1), brain adapter stages (2), playback adapter stages (3), backend internalChat llmTiming (2), backend voiceTurn stages (1).
- Regression state: frontend live-call suite 34/34, backend internalChat + session-compare pass, backend voiceTurn suite blocked by pre-existing better-sqlite3 native-module environment issue, frontend build success, `git diff --check` clean.
- No behavioral changes made in this phase.

## Step 7 — Live-call latency measurement & analysis (2026-11-19)

- Measurement collection reviewed against Phase D-6 instrumentation.
- Live-call turn measurement was not executable in the current environment (requires live mic + backend LLM/TTS pipeline).
- Actual measured sample count: **0** valid live turns.
- Created `docs/VOICE_LATENCY_MEASUREMENT_REPORT.md` documenting collection method, sample status, instrumentation gaps, and limitations.
- No measurements fabricated or extrapolated; no optimization implemented.
- Recommended next step: real live-turn latency data collection (frontend listener wiring + backend listener wiring) before streaming work.

## Step 8 — Live-call trace collector (D-7.1)

- Added `frontend/src/voice/live-call/liveCallTraceCollector.js` (bounded collector: start/stop/clear/exportJsonl/size/dispose) on top of the Phase D-6 emitter.
- Added focused collector tests (capture, stop, bound, export, clear, disabled/not-collecting, failure isolation).
- Frontend suite now 38/38 pass; build, diff-check previously green; no behavioral changes.
- Created `docs/VOICE_LATENCY_COLLECTION_GUIDE.md` documenting activation/export steps and backend separation.

## Next step — Phase D-5: remaining capture/playback adapter layer (planned, not yet implemented)

- Do not expand adapter boundaries or re-architect playback/silence timing in this phase.
- Consider a combined capture+playback adapter facade if duplication of wiring grows.
- Preserve wake phrase/alias behavior, event ordering, endpoint timing, history cap, cancellation tokens, and idempotent stop semantics.
- Protected TTS, prosody, mood/modulation, persona and normal-chat playback systems remain out of scope.
- Use OpenCode for the move, tests, build, and diff review; stop if scope expands unexpectedly.
