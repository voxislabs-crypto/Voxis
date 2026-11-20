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

## Next step — Phase D-5: remaining capture/playback adapter layer (planned, not yet implemented)

- Do not expand adapter boundaries or re-architect playback/silence timing in this phase.
- Consider a combined capture+playback adapter facade if duplication of wiring grows.
- Preserve wake phrase/alias behavior, event ordering, endpoint timing, history cap, cancellation tokens, and idempotent stop semantics.
- Protected TTS, prosody, mood/modulation, persona and normal-chat playback systems remain out of scope.
- Use OpenCode for the move, tests, build, and diff review; stop if scope expands unexpectedly.
