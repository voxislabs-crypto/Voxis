# Voxis Live-Call Latency Baseline (Instrumented)

Phase D-6 — non-invasive latency instrumentation for the live-call pipeline.

## Instrumented stages (frontend)

All frontend events use the contract:

```json
{
  "event": "voice.stage",
  "turnId": "opaque-id",
  "stage": "tts",
  "durationMs": 842,
  "timestampMs": 18422.5,
  "outcome": "success"
}
```

| Stage | Emitted by | Meaning | Duration measured |
|---|---|---|---|
| `turn.accepted` | `VoiceSessionCoordinator` | Turn accepted at commit boundary, brain turn about to start | commit entry → acceptance |
| `brain_turn.start` | `phoneBrainAdapter` | Brain turn begins (voice-turn request start) | — |
| `client.receipt` | `phoneBrainAdapter` | A streamed audio segment is received and converted into a browser Blob URL; use the first event per turn for first-audio latency | `sinceTurnAcceptedMs`: turn acceptance → segment receipt; `durationMs`: brain adapter entry → receipt |
| `audio_retrieval` | `phoneBrainAdapter` | Audio blob retrieval + object URL creation | retrieval start → retrieval end |
| `brain_turn.end` | `phoneBrainAdapter` | Brain turn completed (HTTP response + retrieval) | brain start → end |
| `playback.start` | `PlaybackAdapter` | Phone playback scheduled | — |
| `playback.play` | `PlaybackAdapter` | Play invoked; outcome success/failure on settle | schedule → play |
| `playback.audible` | `PlaybackAdapter` | First HTMLAudioElement `playing` event for the turn | playback scheduled → first audible playback |
| `playback.end` | `PlaybackAdapter` | Playback completion notification (end of playback) | playback start → end |

The adapter records two distinct playback milestones: `playback.play` when the
`play()` promise settles, and `playback.audible` on the first audio element `playing`
event for the turn. The latter is the best browser-native proxy for actual audible
playback; it is emitted once per turn even when the reply contains multiple clips.

## Instrumented stages (backend)

| Stage | Emitted by | Measured window |
|---|---|---|
| `llm` | `internalChatController` via optional `llmTiming` callback | LLM call start → completion/failure |
| `internal_chat` | `voiceTurnController` | internal chat handler duration |
| `tts` | `voiceTurnController` | TTS generation duration |
| `audio_store` | `voiceTurnController` | audio storage duration |
| `voice_turn` | `voiceTurnController` | overall voice-turn handler duration |

## Correlation

- One opaque turn id (`live-call-turn-<ts>-<seq>`) is created per committed live-call
  turn in the coordinator and propagated: coordinator → brain adapter turn context →
  brain adapter → backend request metadata (`turnId`) → backend stage events.
- Playback stages carry the turn id supplied at playback start (`start(url, turnId)`).

## Clock domains

- Frontend durations use the monotonic clock (`performance.now()` via
  `voiceMonotonicNow`).
- Every frontend stage event carries `timestampMs`, an absolute timestamp from the same browser monotonic clock. Subtract timestamps to correlate stages across the coordinator, brain adapter, and playback adapter without mixing unrelated `durationMs` origins.
- `client.receipt.durationMs` is elapsed time from brain adapter entry; `client.receipt.sinceTurnAcceptedMs` is elapsed time from the coordinator's turn-acceptance boundary. Both are monotonic elapsed milliseconds.
- Backend durations use a monotonic clock (`performance.now()` via
  `voiceMonotonicNow`).
- Cross-process (frontend→backend) durations are not calculated; no clock sync attempted.

## Privacy / data boundaries

- Telemetry events contain only: event type, turn id, stage, elapsed durations, monotonic timestamp, and outcome. No content or persona data is included.


## Enablement / viewing

- Frontend: module-level emitter (`frontend/src/voice/live-call/voiceTelemetry.js`).
  Call `enableVoiceStage()` and subscribe via `onVoiceStage(listener)` to observe
  events. Inert (no-op) unless enabled.
- Backend: same module-level emitter is used by controllers; inert unless listeners
  are attached/enabled in-process.

## Known gaps

- Backend stage events are emitted from the voice-turn handler; early-return error
  paths (chat status errors, empty reply, missing personality, empty audio) do not emit
  a `voice_turn` completion event.
- Frontend ↔ backend correlation currently relies on the backend reading the optional
  request `turnId`; the brain adapter forwards it as optional request metadata when
  present.

## Manual live-call measurement

- Existing client/server logs, or ad-hoc instrumentation via the stage emitter, can be
  observed during a live call.
- Actual baseline numbers require live-call measurement; nothing here is a measured value.

## Phase status

- Phase D-6 instrumentation implemented; no behavioral changes were made.
- Regression state at time of instrumentation: frontend live-call suite, backend
  session-compare suite, frontend build, and `git diff --check` all green.
