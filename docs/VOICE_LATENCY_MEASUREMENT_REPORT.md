# Voxis Live-Call Latency Measurement Report — Phase D-7

## Measurement environment

- Workspace: `X:\Voxis`
- Phase D-6 checkpoint: instrumentation implemented via
  `frontend/src/voice/live-call/voiceTelemetry.js` and wired into the coordinator,
  brain adapter, playback adapter, and backend controllers.
- Collection surface: module-level stage emitter (`voice.stage` events with
  `turnId`, `stage`, `durationMs`, `outcome`).

## Collection method

- Events are emitted by the real frontend coordinator/adapter code paths and the real
  backend controller code paths.
- Collection requires registering a listener via `onVoiceStage(listener)` and enabling
  via `enableVoiceStage()` (frontend) / attaching listeners in-process (backend).
- In this phase, no new persistent storage, database, or transport was introduced.
- No transcript, response, audio, personality, or identifying content is carried in
  events.

## Sample count and classifications

- **Actual valid live-call turns measured: 0 (zero).**
- Reason: live-call measurement requires a live microphone, a running backend voice
  pipeline (LLM + TTS), and real audio playback. No such live turn flow was executed in
  this environment.
- The Phase D-6 automated stage-emission tests exercised the instrumentation contract
  with mocked adapters/transports, but those are contract tests, **not** live-turn
  measurements, and their durations are not valid baseline measurements.

## Measurement protocol

- Target: 12 valid live-call turns (4 short, 4 ordinary, 4 longer).
- Status: not executed. Measurement blocked at the collection step.

## Stage statistics

- Not applicable — no valid live-turn samples were collected.
- Stage inventory (from Phase D-6): frontend `turn.accepted`, `brain_turn.start`,
  `audio_retrieval`, `brain_turn.end`, `playback.start`, `playback.play`, `playback.end`;
  backend `llm`, `internal_chat`, `tts`, `audio_store`, `voice_turn`.

## Per-turn anonymized timing table

- Not applicable — no samples.

## Missing or incomplete instrumentation

- Backend voice-turn handler does not emit a `voice_turn` completion event on early
  returns (chat status errors, empty reply, missing personality, empty audio) — only the
  final success path and the catch path emit it.
- Frontend ↔ backend correlation currently relies on backend reading the optional
  request `turnId`.

## Bottleneck ranking

- Not established — no measured samples. No bottleneck can be ranked from data.

## Confidence assessment

- Confidence: **none** for measured latency values.
- Instrumentation correctness: verified via automated tests (34 frontend live-call tests,
  22 backend internal-chat tests, backend session-compare 9/9 passing; frontend build
  passing; diff-check clean).

## Optimization recommendations

- None based on measured data.
- Candidate future work (explicitly not implemented in D-7): incremental LLM delivery,
  TTS generation improvements, audio transport/storage optimization, recognition
  endpointing investigation, playback scheduling optimization.

## Explicit limitations

- No live turns were collected; all reported stage statistics are intentionally absent.
- No measurements were extrapolated, simulated, or fabricated.

## Phase status

- Phase D-7 performed measurement-and-analysis framing only.
- Live-turn collection was not executable in the current environment; D-7 measurement
  deliverable is therefore incomplete pending real data collection.
- No behavioral changes were made in D-6/D-7.
