# Voxis Live-Call Trace Collection Guide — Phase D-7.1

## Purpose

This guide documents how to collect Phase D-6 `voice.stage` telemetry during real
(local) live-call usage, using the existing instrumentation and the optional local
trace collector.

## Existing mechanism

- Emitter module: `frontend/src/voice/live-call/voiceTelemetry.js`
- Events: `{ event, turnId, stage, durationMs, outcome }` (contract only).
- Enablement: `enableVoiceStage()` / `disableVoiceStage()`.
- Listener registration: `onVoiceStage(listener)` returning an unsubscribe function.
- Collector: `createLiveCallTraceCollector({ maxEvents })` in
  `frontend/src/voice/live-call/liveCallTraceCollector.js` — bounded capture, start/stop,
  clear, export (`exportJsonl` → JSONL), dispose.

## Activation and collection (frontend)

```js
import { createLiveCallTraceCollector } from "./liveCallTraceCollector.js";

const collector = createLiveCallTraceCollector({ maxEvents: 200 });
collector.start(); // enables voice.stage emission and begins bounded capture
// ... live call happens ...
const jsonl = collector.exportJsonl(); // JSONL string, one event per line
collector.stop(); // disables emission + stops capture
collector.clear(); // reset buffer
collector.dispose();
```

## Export format

JSONL, one event per line, retaining only emitted contract fields:

`{"event":"voice.stage","turnId":"...","stage":"tts","durationMs":842,"outcome":"success"}`

## Backend events

- Backend emits the same `voice.stage` contract from
  `backend/controllers/voiceTurnController.js` and `backend/controllers/internalChatController.js`.
- The backend uses the same emitter module in its own process.
- Backend-collected events cannot be transported to the browser without adding a new
  transport; per Phase D-7 findings they are kept separate when running locally.

## Privacy and safety

- Collected data: event type, turn id, stage, duration, outcome only.
- No transcripts, responses, audio, prompts, personality data, or identifying info.
- Collector is bounded (default 200 events, drop-oldest) and explicit start/stop.
- Emitter is failure-isolated; collector cannot interrupt live-call behavior.

## Limitations

- No automatic/background collection.
- Frontend ↔ backend unification requires transport not present in this design.
- Live-turn collection still requires the local runtime (mic, backend, TTS) to be active.
