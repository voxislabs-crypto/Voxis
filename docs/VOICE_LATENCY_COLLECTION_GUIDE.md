# Voxis Live-Call Trace Collection Guide — Phase D-7.1

## Purpose

This guide documents how to collect Phase D-6 `voice.stage` telemetry during real
(local) live-call usage, using the existing instrumentation and the optional local
trace collector.

## Existing mechanism

- Emitter module: `frontend/src/voice/live-call/voiceTelemetry.js`
- Events: `{ event, turnId, stage, durationMs, timestampMs, outcome }` plus stage-specific elapsed fields such as `sinceTurnAcceptedMs` for `client.receipt`.
- First audible playback is recorded as `stage: "playback.audible"` on the first audio element `playing` event for each turn.
- Enablement: `enableVoiceStage()` / `disableVoiceStage()`.
- Listener registration: `onVoiceStage(listener)` returning an unsubscribe function.
- Collector: `createLiveCallTraceCollector({ maxEvents })` in
  `frontend/src/voice/live-call/liveCallTraceCollector.js` — bounded capture, start/stop,
  clear, export (`exportJsonl` → JSONL), dispose.

## Activation and collection (frontend)

In local development, `main.jsx` installs a small DevTools bridge at
`window.__VOXIS_LIVE_CALL_TRACE__`. The collector is bounded to 500 stage events
and remains stopped until explicitly started.

```js
window.__VOXIS_LIVE_CALL_TRACE__.start();
// ... run comparable live-call turns ...
window.__VOXIS_LIVE_CALL_TRACE__.stop();
copy(window.__VOXIS_LIVE_CALL_TRACE__.exportJsonl());
```

The copied JSONL contains only stage names, opaque turn IDs, elapsed durations, monotonic timestamps, and outcomes.
To reset without reloading, call `window.__VOXIS_LIVE_CALL_TRACE__.clear()`. The
bridge is development-only and does not activate in production.

The module-level API remains available for other local harnesses:

```js
import { createLiveCallTraceCollector } from "./liveCallTraceCollector.js";

const collector = createLiveCallTraceCollector({ maxEvents: 200 });
collector.start();
const jsonl = collector.exportJsonl();
collector.stop();
collector.clear();
collector.dispose();
```

## Export format

JSONL, one event per line, retaining only emitted contract fields:

`{"event":"voice.stage","turnId":"...","stage":"tts","durationMs":842,"timestampMs":18422.5,"outcome":"success"}`

## Backend events

- Backend emits the same `voice.stage` contract from
  `backend/controllers/voiceTurnController.js` and `backend/controllers/internalChatController.js`.
- The backend uses the same emitter module in its own process.
- Backend-collected events cannot be transported to the browser without adding a new
  transport; per Phase D-7 findings they are kept separate when running locally.

## Privacy and safety

- Collected data: event type, opaque turn id, stage, elapsed durations, monotonic timestamp, and outcome only.
- No transcripts, responses, audio, prompts, personality data, or identifying info.
- Collector is bounded (default 200 events, drop-oldest) and explicit start/stop.
- Emitter is failure-isolated; collector cannot interrupt live-call behavior.

## Limitations

- No automatic/background collection.
- Frontend ↔ backend unification requires transport not present in this design.
- Live-turn collection still requires the local runtime (mic, backend, TTS) to be active.
