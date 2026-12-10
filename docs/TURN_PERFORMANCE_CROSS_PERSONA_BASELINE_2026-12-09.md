# Cross-Persona Turn Performance Baseline — 2026-12-09

## Purpose

Establish a pre-unification performance baseline across text and live voice, separating shared turn preparation from provider/model latency and voice delivery latency.

This is a telemetry-only audit. No runtime behavior, persona configuration, memory state, or routing policy was changed during collection.

## Data sources and method

- Backend turn telemetry: `backend/telemetry/turn-performance.jsonl`.
- Canonical turn records: `backend/voxis.sqlite`, table `canonical_turns`.
- Persona names were joined from `personalities` by `personalityId`.
- For older telemetry records that predate persona identity fields, persona attribution was matched to canonical turns by channel and adjacent timestamps. Newer records include `personaId` and `personaName` directly.
- TTFT means the backend tracker’s time-to-first-token measurement. For voice, it is not necessarily identical to first audible playback.
- The sample is a single-day operational snapshot, not a controlled load test.

## Text results

Successful TTFT samples, milliseconds:

| Persona | Successful samples | Median TTFT | Range | Context-prep observations |
|---|---:|---:|---:|---|
| Zoe (910433) | 5 | 5,780 ms | 2,770–11,389 ms | 18–38 ms across these successes |
| Dark Ara Temp (910435) | 8 | 5,485 ms | 1,352–18,843 ms | 17–53 ms |
| Ara (23) | 4 | 5,820 ms | 4,208–8,713 ms | 17–32 ms |
| Rick Sanchez (25) | 6 | 10,492 ms | 4,671–12,744 ms | Mostly 17–36 ms; one earlier 7,837 ms preparation outlier |
| Dark Ara (24) | 1 | 13,865 ms | 13,865 ms | 68 ms |

Additional outcomes:
- Zoe: one failed text turn in the correlated sample.
- Dark Ara: three failed text turns followed by one successful turn in the correlated sample.
- The other listed text samples completed successfully.

Across the 24 successful text samples, median TTFT was approximately **6,900 ms**, with a range of **1,352–18,843 ms**.

## Voice results

| Persona | Successful samples | TTFT | Context preparation |
|---|---:|---:|---:|
| Rick Sanchez | 1 | 3,615 ms | 54 ms |
| Dark Ara | 2 | 1,671–1,906 ms | 14–26 ms |
| Dark Ara Temp | 1 | 1,709 ms | 20 ms |

All four correlated voice samples completed successfully. This is a small sample and should not be treated as a stable persona ranking.

## Findings

### 1. Text latency is cross-persona

Zoe, Ara, Dark Ara Temp, Rick Sanchez, and Dark Ara all show text TTFT in the multi-second range. The issue is therefore not isolated to Dark Ara.

For most recent text turns, local context preparation is tens of milliseconds while provider request-to-first-content time accounts for nearly all TTFT. Examples include:
- Zoe: 2.77–11.39 seconds.
- Ara: 4.21–8.71 seconds.
- Rick: 4.67–12.74 seconds in the recent cluster.
- Dark Ara Temp: 1.35–18.84 seconds.
- Dark Ara: 13.87 seconds on its successful sample.

### 2. Provider routing and model response dominate the recent text sample

The provider-attempt records show long request-to-first-content waits on successful OpenRouter requests, including NVIDIA Nemotron free routes and Muse Ember free. Dark Ara's failed chain included a primary 502, repeated 429 rate limits, and a 400 invalid-argument response. The earlier Lyria catalog-filter correction removes inappropriate audio-generation models from chat fallback candidates, but it does not address free-route capacity or the overall wait before first content.

### 3. Context preparation is usually healthy, but has a distinct outlier

Most recent text preparation measurements are approximately 17–68 ms. One earlier Rick text turn recorded 7,837 ms of context preparation, so a separate intermittent preparation-path issue remains possible. It should not be conflated with the much more common provider-side TTFT delay.

### 4. Voice is faster in this sample, but the comparison is not yet fully instrumented

The four correlated voice samples reached the backend first-token marker in 1.67–3.62 seconds. The existing voice telemetry does not expose the same provider-attempt detail in these records, and backend TTFT is not the same as first audible audio. A future comparison must capture first-audio and playback-start markers alongside backend generation.

## Architectural implications

The evidence supports the direction **one cognitive turn, multiple delivery transports**:

1. Unify canonical conversation state, persona identity, history selection, memory context, prompt construction, and turn lifecycle.
2. Keep text streaming and voice/audio delivery as transport-specific adapters.
3. Keep provider routing and recovery shared where their contracts are compatible; do not let each transport silently develop a different fallback policy.
4. Preserve separate metrics for context preparation, provider request-to-first-content, first token, first audio, playback start, and total completion.
5. Do not change persona prompts or memory architecture to address provider latency.

## Next measurement requirements

Before and after unification, collect at least 10 paired text/voice turns per representative persona under comparable context sizes. Include:
- persona ID and channel;
- message/history counts and prompt-size structural metrics;
- context-preparation duration;
- provider/model, status, fallback count and reason;
- request-to-headers and request-to-first-content;
- first token, first audio, playback start, and total completion;
- success/failure and cancellation outcome.

Do not store transcript, prompt, or response content in performance telemetry.

## Baseline conclusion

The current evidence identifies a **global text-path/provider-latency concern with intermittent preparation-path outliers**, not a Dark Ara-only defect. Dark Ara additionally exposed a particularly poor fallback chain. Live voice appears faster in the small available sample, but needs first-audio instrumentation for a fair comparison.

No runtime code or configuration was changed as part of this baseline report.
