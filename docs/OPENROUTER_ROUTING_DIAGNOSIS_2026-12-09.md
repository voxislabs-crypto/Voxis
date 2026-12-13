# OpenRouter Routing Diagnosis — 2026-12-09

## Scope

Follow-up to `TURN_PERFORMANCE_CROSS_PERSONA_BASELINE_2026-12-09.md`. This records the routing investigation and the guarded fallback-order improvement.

## Observed behavior

- The runtime LLM configuration currently resolves to provider `openrouter` with primary model `openrouter/auto`.
- The persisted catalog contains 439 model entries.
- The fallback catalog contains multiple free-tagged models, including Muse Ember, Recursive Flint, Scaledown, Liquid, Particle, NVIDIA Nemotron, and Gemma.
- The failed Dark Ara request sequence attempted the configured free-model candidates before reaching `openrouter/auto`. The attempts included repeated 429 responses, a 502, and an invalid-argument 400.
- Once Auto was reached, the recorded request-to-first-content time was approximately 1.5 seconds.
- A successful fallback is persisted through `persistWorkingModel()` / `setLlmRuntimeConfig()`. The active model is therefore shared runtime state: a successful turn can change the primary model used by subsequent turns from other personas.

## Two distinct latency paths

1. **Recovery-chain delay:** a failed primary can trigger many catalog retries before a viable route is reached.
2. **Slow successful primary:** some requests return successfully but take 5–19 seconds to produce first content. Fallback ordering cannot fix a request that eventually succeeds without error. This requires a separate first-token deadline / latency policy.

## Guarded improvement

Added optional environment flag:

`OPENROUTER_AUTO_FALLBACK_EARLY=true`

When enabled, and only when the active provider is OpenRouter and the catalog contains `openrouter/auto`, Auto is moved to the first fallback position after the selected primary model fails.

When unset or false, the existing catalog order is preserved. This is deliberate: Auto has no fixed router fee, but the selected underlying model is billed at its own rate. A catalog `isFree` flag for the router slug must not be interpreted as a guarantee that the selected underlying model is free.

The flag was not added to `backend/.env` and was not enabled. No provider configuration or billing behavior was changed.

## Voice measurement improvement

Added `playback.audible` to the live-call playback telemetry. It fires once per turn on the first audio element `playing` event and measures elapsed time from playback scheduling. This separates:
- `playback.start`: playback scheduled;
- `playback.play`: `play()` promise settled;
- `playback.audible`: browser reports actual playback has begun.

This is a browser-native proxy for first audible playback, not a microphone loopback measurement.

## Verification

- `backend/tests/llmService.test.js`: 34 passed.
- `frontend/src/voice/live-call/__tests__/PlaybackAdapter.test.js`: 24 passed.
- `npm run build` in frontend: passed.
- `node --check` for modified backend and playback modules: passed.
- `git diff --check`: passed.

The frontend build emitted existing Vite deprecation warnings and a large-chunk warning; it completed successfully.

## Next decision

Collect fresh turns with the currently persisted `openrouter/auto` primary and compare text TTFT against the earlier free-model chain. If a fixed free-only model policy is required, define an explicit allowed-model / cost ceiling before enabling Auto as an early fallback.

The next latency engineering item is a configurable first-token deadline for slow successful streams. It must be opt-in, abort only the stalled attempt, preserve caller cancellation semantics, and never restart after content has already been emitted.
