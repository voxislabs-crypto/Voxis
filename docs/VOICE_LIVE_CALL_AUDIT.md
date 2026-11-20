# Voxis Live Call — Non-destructive Architecture Audit

**Workspace:** `X:\\Voxis`
**Audit scope:** Current browser live-call path and its direct integration boundary.
**Status:** Audit only. No existing source files, persona files, modulation files, TTS files, or speech-director files were modified.

## Executive finding

The current "LiveKit" phone implementation is not a LiveKit media transport. It is a browser-based phone session controller built around Web Speech Recognition, a client-side state machine, a non-streaming HTTP voice-turn endpoint, whole-response TTS synthesis, temporary audio storage, and buffered audio playback.

The most consequential mismatch is that the client pauses/aborts browser microphone recognition while the assistant is speaking, even though the session state machine has interruption/barge-in logic. Therefore the interruption logic cannot receive real caller speech during playback in the current integration.

## Current path

1. `ChatWindow.jsx` starts browser `SpeechRecognition` (continuous + interim results, en-US).
2. `createLiveCallHearing()` consolidates recognition results and applies a 1-second silence timer to settle a transcript.
3. `createLiveKitVoiceSession()` handles wake phrase, transcript accumulation, endpoint timing, session-local message history (bounded to 40), turn state, and nominal interruption logic.
4. The frontend POSTs to `/voice-turn` with transcript and session messages.
5. `voiceTurnController.js` calls `internalChatHandler()`, then synthesizes a complete audio buffer through `generateSpeechAudio()`.
6. The audio buffer is stored in `voiceAudioStore.js` (memory-only, TTL and capacity bounded); the response includes a temporary audio URL.
7. The frontend fetches the entire audio resource into a Blob/object URL and plays it through the existing HTML audio element.

## Observed structural bottlenecks

- **Mic closed during assistant playback:** the speaking-phase callback invokes input hold and aborts recognition; recognition result handlers also reject events while playback is flagged. This makes the existing barge-in state machine unreachable from the current browser integration during playback.
- **Serial turn pipeline:** recognition/endpointing → HTTP brain turn → full TTS generation → audio retrieval → playback. The user cannot hear initial output while the TTS response is still being generated.
- **Whole-buffer audio:** no incremental audio chunk delivery or playback queue in the phone path.
- **Transport naming vs implementation:** `livekitVoiceSession.js` supplies client session/turn logic; the current media capture and playback are browser-native rather than an actual LiveKit media transport.
- **Session-local history:** the session controller keeps an in-memory browser-side history capped at 40 messages and sends it with the turn. The current phone route is not the durable normal-chat persistence path. This audit does not propose changing conversation persistence or identity scope as part of the live-call skeleton replacement.
- **Large integration surface:** the live-call UI and lifecycle are embedded in `ChatWindow.jsx`, which also contains normal chat, recording, audio, and speech playback logic. Extraction should be narrow and staged.

## Protected integration foundation — do not modify in this replacement

The following are considered protected and should remain intact; the redesigned phone layer should call/use them through existing APIs or narrowly reviewed additive adapters:

- `backend/services/ttsService.js` and its provider routing/voice-profile handling.
- `backend/services/speechDirector.js` (speech packet / expressive voice decisions).
- `backend/services/prosodyCompiler.js`.
- `backend/services/moodVoice.js`.
- `backend/services/emotionSpectrum.js`.
- `backend/services/turnMood.js` and the broader mood/modulation system.
- `backend/services/voiceProfileSanitizer.js`.
- `backend/services/openVoiceAdapter.js`, `piperWorker.js`, `rvcAdapter.js`, and provider-specific voice services.
- Persona schema, personality definitions, voice-profile configuration, speech styles, vocal mannerisms, and character assets.
- Existing normal-chat speech playback queue and associated SFX/EPF systems.

No changes to these files are included in this audit.

## Existing files on the current path

- `frontend/src/components/ChatWindow.jsx` — phone UI, browser recognition, lifecycle callbacks, Blob playback and teardown.
- `backend/services/livekitVoiceSession.js` — hearing accumulator, wake matching, endpointing, turn state machine and simulated phone-script comparison.
- `backend/controllers/voiceTurnController.js` — current non-streaming phone endpoint and synthesis/storage.
- `backend/controllers/internalChatController.js` — reused brain orchestration primitive.
- `backend/services/voiceAudioStore.js` — bounded, TTL in-memory audio clip store.
- `backend/routes/chatRoutes.js` and `backend/routes/internalChatRoutes.js` — endpoint exposure/auth boundaries.
- `backend/tests/voiceSessionCompare.test.js` — model/script comparison tests, not a real browser/media integration test.
- `backend/tests/voiceTurn.test.js` — route/controller behavior tests.

## Recommended replacement boundary

Replace only the phone/live-call transport and lifecycle plumbing with an isolated, explicit adapter/controller layer. Do not redesign the persona, modulation, voice rendering, or normal-chat systems.

### Target stages

1. **Capture adapter:** a continuous input path with explicit VAD/utterance events; no automatic mic shutdown merely because Voxis is speaking. Must include echo-aware handling and a guard against self-audio being treated as caller speech.
2. **Turn coordinator:** explicit states (idle, listening, endpointing, thinking, speaking, interrupted, recovering, error, stopping); token/cancellation semantics; transcript and state ownership; race-safe teardown.
3. **Brain adapter:** keep a narrow interface to the existing Voxis turn logic. Streaming text should be considered separately from conversation persistence/identity refactoring.
4. **Speech-output adapter:** preserve the existing expressive TTS pipeline. The first implementation should investigate whether chunked/streamable provider output or sentence-level synthesis can be exposed additively without changing foundational TTS behavior.
5. **Playback queue:** incremental delivery, ordered playback, cancellation of queued/active audio on barge-in, and lifecycle events that the coordinator can consume.
6. **UI adapter:** keep phone-specific UI state out of the rest of the giant chat component as much as practical; initially extract only phone lifecycle into a small hook/module with compatibility wiring.

## Safety and implementation rules

- Audit dependency edges and test coverage before changing code.
- Preserve all wake phrase/alias behavior, including Focus, unless separately authorized.
- Do not change TTS, speech-director, prosody, modulation, personality, or voice-profile source files in this replacement effort.
- Avoid touching normal-chat speech playback and its queues/SFX.
- Add new modules and tests first; prefer additive adapters.
- Use diffs for any existing-file edits and review the affected hunks before applying.
- Establish an explicit baseline for tests/builds before implementation.
- Keep a rollback point for every replacement step.
- Do not remove the current path until a replacement can pass isolated tests and an end-to-end validation.

## Suggested incremental sequence

**Phase A — map and baseline:** document dependency graph, current lifecycle, test baseline and protected files. (This audit.)
**Phase B — isolate coordinator:** extract phone session lifecycle/state handling into a new module while preserving current behavior; no streaming redesign yet.
**Phase C — continuous capture + interruption:** introduce capture/VAD and echo handling; verify real barge-in and false-interruption cases.
**Phase D — streaming response/audio:** add incremental output and queue, keeping the existing TTS expressive pipeline intact.
**Phase E — UI integration:** wire the new phone modules into ChatWindow with minimal edits and controlled diff.
**Phase F — regression + cutover:** test persona/voice behavior, interruption, cancellation, race conditions, wake aliases, auth, and existing normal-chat playback. Cut over only after evidence supports it.

## Audit conclusion

The current problem is concentrated in the live-call transport/lifecycle and its non-streaming endpoint, not in the character/voice foundation. The redesign should be a bounded structural replacement with protected integration points. This audit deliberately makes no source-code changes to existing implementation files.
