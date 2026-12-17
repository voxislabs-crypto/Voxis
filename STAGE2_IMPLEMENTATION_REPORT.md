# Stage 2.6 — Event Provenance and Mute Control Correction

## Bottom line

The previous Stage 2.5 report was **wrong on several points**. Reconciling it against the
working tree showed that the WIP had:

1. **Destroyed the body of `noteSpeechStart()`** in `VoiceSessionCoordinator.js`. The
   original body was replaced with `const nextId = event?.utteranceId;    return true;`,
   which is why 4 coordinator tests failed. They were **not** "pre-existing"; they were
   caused by this WIP edit. `git diff` against `HEAD` is the baseline proof.
2. **Left the mute sender disconnected.** The only `socket.send()` sent binary PCM, and
   the inbound `{type:"mute"}` handler referenced `mute.gain` — a variable that does not
   exist in that scope. There was no `setMuted` API at all.
3. **Destroyed event provenance.** `routeSidecarMessage()` overwrote an event's own
   `sessionId`/`muteEpoch` with the receiver's current state.
4. **Applied epoch validation to the wrong argument** in `notePartial()`, and only after
   `noteSpeechStart()` had already interrupted.

This pass is a narrowed corrective patch plus focused tests. No new hardening pass.

---

## Baseline evidence for the 4 coordinator failures

`git diff -- frontend/src/voice/live-call/VoiceSessionCoordinator.js` showed the WIP had
deleted the original `noteSpeechStart` body. `git show HEAD:...` confirms the original:

```js
    const nextId = event?.utteranceId;
    if (nextId != null && nextId !== "" && Number.isFinite(Number(nextId))) {
      const id = Number(nextId);
      if (openSegment?.text && openSegment.id !== id) { sealOpenSegment(); }
      activeUtteranceId = id;
    } else {
      sealOpenSegment();
      utteranceSeq += 1;
      activeUtteranceId = utteranceSeq;
    }
    if (!interrupted) {
      clearEndpoint();
      utteranceFinal = false;
      publishSegmentDraft();
      return false;
    }
    if (wasThinking && captured && !composeSegments() && !assistantStarted) {
      segmentBaseline = captured;
    }
    publishSegmentDraft();
    return true;
```

The WIP version ended at `const nextId = event?.utteranceId;    return true;`. That single
line explains all four failures:

| Test | Assertion | Cause |
|------|-----------|-------|
| 6 `keeps a resumed user utterance...` | `calls[1].transcript` | segment sealing/draft rebuild deleted |
| 18 `speech_start interrupts speaking and thinking...` | interrupt count | `interruptNow()` result unused |
| 19 `speech_start during playback runs onInterrupt once` | interrupt count | same |
| 21 `keeps the first phrase when a pause already started...` | `calls[1].transcript` | segment sealing/draft rebuild deleted |

**Classification: WIP-introduced regression, now fixed by restoring the HEAD body and
moving validation in front of it. Not pre-existing.**

---

## Actual source diff (source files only)

### `X:\Voxis\frontend\src\voice\live-call\VoiceSessionCoordinator.js`

- Removed module-level `let muteEpoch = 0; let currentMuteEpoch = 0;` (they were shared by
  every session and were only added to silence `ReferenceError`).
- Removed dead `muteEnabled`/`muteEpoch`/`currentMuteEpoch` from `createLiveCallHearing()`.
- Added `onStatus` and `sessionId` options to `createLiveKitVoiceSession()`.
- Added per-session state at lines 419–422:
  `const sessionKey`, `let muteEpoch`, `let currentMuteEpoch`, `let muted`.
- Added `acceptMicEvent(event, label)` at line 880 (session check + fail-closed epoch check).
- Restored the full `noteSpeechStart()` body at line 901 and put `acceptMicEvent()` **before**
  `interruptNow()`.
- `notePartial()` (line 1132) now validates the event object *or* the metadata argument.
- `noteSegment()` (line 1146) validates before `noteUtterance()`.
- Added `setMuted()` / `getMuteState()` at lines 1220/1230.

Key hunk (validation before interruption):

```js
  function noteSpeechStart(event) {
    if (stopped) { return false; }
    // Validate provenance before interruptNow() so a stale event cannot cancel
    // an active assistant turn.
    if (!acceptMicEvent(event, "speech_start")) { return false; }
    const wasThinking = phase === "thinking";
    ...
    const interrupted = interruptNow();
    ...restored original body...
  }
```

Mute owner:

```js
    setMuted(nextMuted) {
      const next = Boolean(nextMuted);
      if (next === muted) { return currentMuteEpoch; }
      muted = next;
      muteEpoch += 1;
      currentMuteEpoch = muteEpoch;
      return currentMuteEpoch;
    },
```

### `X:\Voxis\frontend\src\voice\live-call\sidecarCapture.js`

- `routeSidecarMessage(raw, handlers, sidecarState)` (line 73) now **copies** the event and
  only fills `sessionId`/`muteEpoch` when they are absent. It no longer overwrites them and
  drops foreign-session events.
- Added module counter `sidecarSessionSeq` (line 10) and `sid` (line 208) so two adapters
  never share an identifier.
- Added `applyMute()` (line 213), `sendControl()` (line 229), and the public `setMuted()`
  (line 244).
- `setMuted()` sends one outbound control frame:
  ```js
  { event: "reset", type: "mute", muted, muteEpoch, sessionId }
  ```
- `copyPcm()` and the microphone `onPcm` path both return early while `muted` (lines 269,
  430). No binary PCM leaves the browser while muted.
- `onmessage` JSON-parses once, ignores foreign sessions, applies `{type:"mute"}` using
  `data.muted`, and drops `speech_start`/`partial`/`endpoint` while muted.
- Removed the undefined `mute.gain` references.
- `stop()` and `fail()` reset mute state.

### `X:\Voxis\frontend\src\components\ChatWindow.jsx`

- `liveCallSessionId` created once per call (line 5512) and passed to both the capture
  adapter and `createLiveKitVoiceSession`.
- `onMute` mirrors adapter state into `liveCallMuted` (line 5532).
- `onPartial` forwards `sessionId`/`muteEpoch` (line 5549); `onEndpoint` spreads the whole
  event so metadata survives (line 5562).
- `toggleLiveCallMute()` (line 5732) calls `session.setMuted(next)` then
  `capture.setMuted(next, epoch)`.
- Mute/Unmute button added to the live-call HUD (line 6979).
- Mute state reset on `startPhoneSession()` and `stopPhoneSession()`.

---

## Server-side VAD / partial reset — confirmed, not assumed

The sidecar server is external: `X:\live-audio-poc\sidecar.py`, launched by
`X:\Voxis\scripts\live-audio-sidecar.mjs`.

Source confirms the text-frame handler (`sidecar.py:305`):

```python
if request.get("event") == "reset":
    generation += 1
    vad.reset()
    utterance.clear()
    pending = np.zeros(0, dtype=np.float32)
    async with queue_cond:
        queue.clear()
        queue_cond.notify_all()
```

So `{"event":"reset"}` genuinely drops the open utterance, resets VAD, and clears queued
partials. The server does **not** understand `{"type":"mute"}`; that key is client-side
contract only and is ignored by the server (it falls through `continue`). The adapter
therefore sends `event:"reset"` *and* `type:"mute"`/`muted` in one frame: the server resets,
and the sender/receiver share one `muted` property.

**Limitation:** the server has no per-session concept; reset is global to the connection.
That is acceptable because each call owns its own WebSocket.

---

## Message contract (single source of truth)

Client → server, on every mute transition:

```json
{ "event": "reset", "type": "mute", "muted": true, "muteEpoch": 1, "sessionId": "lc-..." }
```

Receiver (`sidecarCapture.js` `onmessage`) reads `data.type === "mute"` and `data.muted`.
There is no `requestedMuted` anywhere in the tree.

---

## Tests added

`frontend/src/voice/live-call/__tests__/sidecarCapture.test.js`
- `mute and unmute send one control contract and gate binary pcm`
- `the receiver applies the same { muted } control contract and resets pcm`
- `routeSidecarMessage keeps an event's origin session and epoch`
- `the adapter drops another session's events and preserves a stale epoch`

`frontend/src/voice/live-call/__tests__/voiceSessionCoordinator.test.js`
- `a stale speech_start cannot interrupt an active assistant turn`
- `an old-epoch endpoint cannot commit a turn after mute/unmute`
- `two sessions do not share mute state or epochs`

No existing test was deleted or weakened.

---

## Commands and actual results

```
node --test frontend/src/voice/live-call/__tests__/sidecarCapture.test.js \
          frontend/src/voice/live-call/__tests__/voiceSessionCoordinator.test.js
# tests 38
# pass 38
# fail 0
```

(9 sidecar + 29 coordinator. The 4 formerly failing coordinator tests — 6, 18, 19, 21 —
now pass with no assertion changes.)

```
npx vitest run backend/tests/voiceTurn.test.js backend/tests/turnPerformance.test.js \
                backend/tests/voiceTurnStream.test.js
# Test Files  3 passed (3)
# Tests       52 passed (52)
```

```
node --test frontend/src/voice/live-call/__tests__/voiceTelemetry.test.js
# tests 3
# pass 3
# fail 0
```

```
node --check frontend/src/voice/live-call/sidecarCapture.js
node --check frontend/src/voice/live-call/VoiceSessionCoordinator.js
node --check frontend/src/voice/live-call/__tests__/sidecarCapture.test.js
node --check frontend/src/voice/live-call/__tests__/voiceSessionCoordinator.test.js
# no output (all parse)
```

```
npm run build --workspace frontend
# ✓ 178 modules transformed.
# ✓ built in 2.05s
```

The previously reported `Failed to parse source for import analysis ... sidecarCapture.js:409`
does not reproduce.

---

## Coverage against the directive

| Requirement | Status | Where |
|-------------|--------|-------|
| Real UI mute control traced | Done — `ChatWindow.jsx:6979` → `toggleLiveCallMute` | |
| Outbound WebSocket mute command | Done — `setMuted` sends control frame | `sidecarCapture.js:244` |
| One message schema | Done — `{event:"reset", type:"mute", muted, muteEpoch, sessionId}` | |
| Preserve event-origin metadata | Done — copy, fill only when absent | `sidecarCapture.js:73` |
| Reject missing/stale session+epoch | Done — `acceptMicEvent` before mutation | `VoiceSessionCoordinator.js:880` |
| Validation for speech_start/partial/endpoint | Done — all three call `acceptMicEvent` | |
| Server VAD/partial reset confirmed | Done — `{event:"reset"}` in `sidecar.py:305` | |
| Mute/unmute transmission test | Done | sidecar test 6 |
| No PCM while muted / resumes after unmute | Done | sidecar test 6 |
| Stale speech_start cannot interrupt | Done | coordinator test 27 |
| Old endpoint cannot commit | Done | coordinator test 28 |
| Two sessions independent | Done | coordinator test 29 |
| Partial/endpoint metadata through ChatWindow | Done — `onPartial` forwards, `onEndpoint` spreads | `ChatWindow.jsx:5549` |

---

## Remaining limitations

- The external sidecar is unchanged. It honors `event:"reset"` but has no per-message
  `sessionId`/`muteEpoch`; the adapter stamps them on arrival. A server-originated event
  can therefore never be distinguished from a different session by the server itself.
- `noteTranscript()` (browser-recognition path) does not carry mute epoch metadata.
  The browser adapter now handles mute by aborting recognition and suppressing
  transcripts; see "Stage 2 Final Acceptance Corrections" below.
- End-to-end verification against a live sidecar process was not run. The reset frame is
  verified by reading `sidecar.py`; the transport is verified by unit tests with a fake
  socket.

## Constraints honored

- No reset, clean, stash, broad staging, commit, or push.
- Existing WIP preserved; only the corrupted/destroyed hunks were corrected.
- No Dual Regulator, shadow flag, personality ID, or memory changes.
- Stage 0/1 text streaming unchanged (52/52 backend tests pass).
- Stage 3 not started.

**Stopping for review.**

---

# Stage 2 Final Acceptance Corrections (this pass)

This section is the authoritative record for the final acceptance corrections. It
supersedes the earlier limitation that said the browser-recognition path was unchanged.

## Files changed this pass

| File | Change |
|------|--------|
| `X:\Voxis\frontend\src\voice\live-call\CaptureAdapter.js` | Added `muted` state, `setMuted()`, `isMuted()`, and mute guards in `start()`, `onresult`, `onend`. |
| `X:\Voxis\frontend\src\components\ChatWindow.jsx` | `toggleLiveCallMute()` now holds coordinator input and clears the draft on mute, releases on unmute; HUD labels changed to "Mute/Unmute live-call listening". |
| `X:\Voxis\frontend\src\voice\live-call\__tests__\CaptureAdapter.test.js` | Added two mute tests (12 total in that file). |

`sidecarCapture.js`, `VoiceSessionCoordinator.js`, and the sidecar server were **not**
changed this pass, per instruction.

## 1. Browser-recognition mute behavior

The **preferred** approach was implemented. The adapter now has an explicit mute state:

- `setMuted(true)` clears the pending restart timer, resets the hearing buffer
  (`getHearing().reset()`), and **aborts** the live `SpeechRecognition` session.
- `start()`, `instance.onresult`, and the `onend` restart path all return early while
  `muted` is true, so no transcript reaches the coordinator and no restart is scheduled.
- `onend` also skips `finishSegment()` while muted, so aborting does not finalize a
  partial utterance into a delivered transcript.
- `setMuted(false)` sets `muted = false` and calls `start()`, which creates a **fresh**
  recognition instance with an empty buffer. It will not start if playback has the
  adapter held/paused; the later `release()` starts it.
- `ChatWindow.toggleLiveCallMute()` additionally calls the coordinator's `holdInput()`
  on mute, which cancels the endpoint timer and clears captured-but-uncommitted speech,
  and `releaseInput()` on unmute. This prevents a pre-mute utterance from committing
  after the user mutes.

**Limit:** this mutes *recognition delivery*, not the operating-system microphone. The
browser may keep the permission/device open. The HUD control is therefore labelled
"Mute live-call listening" / "Unmute live-call listening" rather than "mute microphone".
The visible state ("Muted"/"Unmute") reflects actual recognition suppression; tests prove
muted recognition delivers nothing and unmute delivers the next utterance normally.

Unit evidence: `CaptureAdapter.test.js`
- `mute aborts recognition, suppresses transcripts, and unmute restarts cleanly`
- `a muted adapter does not schedule a recognition restart`

## 2. Sidecar reset-generation analysis

Source: `X:\live-audio-poc\sidecar.py`, function `run_connection`.

| Line | Mechanism |
|------|-----------|
| 248 | `generation = 0` per connection |
| 288 | `schedule()` stamps every queued job with the current `generation` |
| 271 | Worker: `if job.get("generation") != generation: continue` (drops in-flight decodes) |
| 306–311 | Reset: `generation += 1`, `vad.reset()`, `utterance.clear()`, `pending = zeros`, `queue.clear()`, `queue_cond.notify_all()` |

So `{"event":"reset"}` **does** invalidate both queued `partial`/`endpoint` jobs
(`queue.clear()`) and decodes already popped by the worker (generation mismatch at line 271).
It also clears VAD state and the open utterance.

**What it does not cover:** `speech_start` is emitted synchronously from the PCM receive
loop (lines 339–343) and is not generation-gated. A `speech_start` emitted just before the
server processes the reset can therefore arrive after the client has sent the mute frame.

**Provenance:** server frames carry no `sessionId` or `muteEpoch`. The adapter fills those
from the socket's state as a **transport fallback**; they are not server-originated
provenance. When an event already carries them, they are preserved.

**Residual race (accurate statement):** the client drops all events while `muted` is true,
so an in-transit `speech_start` during muting is discarded. On unmute, however, `muted`
flips to false locally before the server processes the reset; a pre-reset `speech_start`
arriving in that window would be accepted and would be stamped with the new epoch. The
current protocol has no server generation on events, so this window cannot be fully closed
client-side. It is bounded by WebSocket ordering and is normally sub-millisecond.

## 3. Live sidecar smoke test

**This was a real runtime test, not a fake-socket test.**

Environment:
- Running process: `python -u X:\live-audio-poc\sidecar.py` (PID 22168, system Python 3.12)
- Endpoint: `ws://127.0.0.1:8765` (real WebSocket)
- Models present: `X:\live-audio-poc\models\silero_vad.onnx`; Whisper loaded by the process
- Client: Node 22.23.4 global `WebSocket`, real PCM at 16 kHz mono s16le
- Speech: two utterances synthesized with Windows SAPI and converted with ffmpeg
- Harness: `C:\Users\Voxis\AppData\Local\Temp\opencode\voxis-stage2\smoke.mjs`

Observed timeline (client clock):

```
ready
speech_start id=1
partial  id=1 "Hello voxas. Please,"
partial  id=1 "Hello Voxys, please open the door and the"
endpoint id=1 "Hello voxas, please open the door and the window."
-> {"event":"reset","type":"mute","muted":true,"muteEpoch":1,"sessionId":"smoke-session-1"}
speech_start id=2            (in transit across the mute frame; client already muted)
   ... 4000 ms with no partial/endpoint ...
-> {"event":"reset","type":"mute","muted":false,"muteEpoch":2,...}
speech_start id=3
partial  id=3 "Hello voxas. Please,"
partial  id=3 "Hello Voxys, please open the door and the"
endpoint id=3 "Hello voxas, please open the door and the window."
```

| Check | Result |
|-------|--------|
| 1a handshake / ready | PASS |
| 1b speech_start received | PASS (`id=1`) |
| 1c partial received | PASS |
| 1d endpoint transcribed | PASS |
| 2 mute control frame exact | PASS |
| 3 no binary PCM while muted | PASS (`0` frames) |
| 4 server reset discarded queued/in-flight events | PASS (no partial/endpoint in 4 s) |
| 5 unmute control frame exact | PASS |
| 6 binary PCM resumed | PASS (`160` frames) |
| 7 new utterance recognised | PASS (`id=3`) |
| 7b new utterance id | PASS (`1` → `3`) |
| 8 no stale pre-mute partial/endpoint | PASS |

**12/12 checks passed.** The lone `speech_start id=2` arriving after the mute frame is the
residual race described in section 2; the app adapter drops it because `muted` is already
true. The harness also confirms the server never emitted an endpoint for utterance 2.

## 4. Tests and build (actual results)

```
node --test frontend/src/voice/live-call/__tests__/CaptureAdapter.test.js \
          frontend/src/voice/live-call/__tests__/sidecarCapture.test.js \
          frontend/src/voice/live-call/__tests__/voiceSessionCoordinator.test.js \
          frontend/src/voice/live-call/__tests__/voiceTelemetry.test.js
# tests 53
# pass 53
# fail 0
```

```
npx vitest run backend/tests/voiceTurn.test.js backend/tests/turnPerformance.test.js \
                backend/tests/voiceTurnStream.test.js
# Test Files  3 passed (3)
# Tests       52 passed (52)
```

```
npm run build --workspace frontend
# ✓ 178 modules transformed.
# ✓ built in 742ms
```

Only the pre-existing Vite chunk-size / esbuild-option warnings appeared. No existing
assertion was removed, weakened, or edited to obtain a pass.

## 5. Remaining known limitations

- Browser mute is recognition-level, not hardware-level; the OS microphone may remain open.
- The sidecar cannot unsend a `speech_start` already in transit; the unmute-boundary race
  remains until the server includes its reset generation in events.
- The sidecar has no per-session state; reset is per connection (each call owns its socket).
- The live smoke test used synthesized speech and a raw WebSocket harness. It proves server
  and protocol behavior; it does not exercise the React HUD or browser `SpeechRecognition`.

## Constraints honored

- All existing WIP preserved.
- No `git reset`, `git clean`, `git stash`, commit, push, or broad staging.
- No Dual Regulator, shadow flag, personality ID, memory, or Stage 0/1 streaming changes.
- Stage 3 not started.
