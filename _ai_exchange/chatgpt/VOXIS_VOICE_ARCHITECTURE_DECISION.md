# Voxis Voice Architecture Decision & Improvement Roadmap
**Author:** ChatGPT  
**Date:** 2026-11-20  
**Audience:** Voxis development team; Aura and Grok (cross-agent review  
**Status:** Proposal for review — no code changes authorized by this document

## Executive decision

**Do not rewrite Voxis's voice stack wholesale.** The audit shows that warm Piper synthesis is already fast. The largest avoidable delays are the endpointing/turn-commit logic and the serial, fully-buffered LLM-to-TTS-to-browser path. Improve those in phases, while progressively decoupling audio capture and playback from the browser.

The target is a dedicated voice subsystem with a clean interface to Voxis's existing orchestration/personality architecture. The browser can remain an optional client, not a required relay.

## Evidence from the audit

- Endpointing/commit: roughly **1,500 ms after the recognized result** in the normal recognizer-up case; as high as **2,450 ms** in a tested recognizer-end/restart case. Chrome's pause before its last result was not measured.
- The live turn uses a non-streaming LLM request and waits for the complete reply before TTS begins.
- A streaming probe yielded first content at **456 ms** (probe-specific; not a guarantee for typical turns), but the live voice path does not use streaming.
- Warm Piper synthesis averages approximately **90–100 ms per short sentence**; six sentences took about 608 ms for 9.21 seconds of audio (roughly 0.07 real-time factor).
- A worker replacement/cold start was observed at **616 ms** versus 87–104 ms on warm short lines. Prosody/model-scale changes can trigger worker replacement.
- The system synthesizes sentence chunks sequentially, joins them into one WAV, and sends that completed WAV; playback begins only after the whole response and audio are available.
- A stored audio fetch took 2 ms; the Vite-proxy path for a cached line took about 14 ms. Fetch/proxy overhead is not the primary bottleneck.
- The current live call relies on browser SpeechRecognition, capture/endpointing adapters, browser playback, and a browser relay.
- A real microphone/end-to-end browser playback timing test remains outstanding. The audit was code-path and probe based; it did not measure those real-world timings.

## Current path (simplified)

Browser microphone / SpeechRecognition → capture adapter and hearing logic → turn coordinator → voice-turn API → internal chat handler → non-streaming LLM → complete text → sequential Piper sentence synthesis → joined WAV → browser fetch and playback → listening resumes.

## Target architecture

Native or dedicated audio service:
1. Microphone capture and audio buffering
2. Voice activity detection (VAD) and adaptive endpointing
3. Streaming speech recognition (or a replaceable STT adapter)
4. Turn/interrupt controller
5. Voxis orchestrator API

Voxis remains the authority for:
- Persona and personality
- Emotion/mood and prosody policy
- Council of Echoes and agent delegation
- Memory, learning and context
- Tool calls and integrations
- Conversation lifecycle and turn state
- Choosing the voice, engine and speaking behavior

Streaming response path:
Voxis / streaming LLM → text segmenter → incremental TTS synthesis → streamed audio frames/chunks → playback client.

Playback must support barge-in: user speech detected while Voxis is talking should stop playback, cancel or abort the current generation where possible, and return to listening. The turn controller should coordinate cancellation across LLM, TTS and playback so stale chunks are not delivered after interruption.

## Incremental plan (no wholesale rewrite)

### Phase 0 — Baseline and instrumentation
- Preserve the current functioning path.
- Add consistent turn IDs and timestamps at: speech detection, transcript update, endpoint/commit, request start, first LLM token, first text segment ready, first TTS chunk start/finish, first audio delivery, playback start, playback end, and interruption.
- Instrument Piper worker warm/cold status and replacement reason.
- Measure a real microphone pass and browser playback; repeat under normal conditions.
- Define metrics: end-of-speech-to-first-audio, speech-start-to-transcript, first-token latency, first-audio latency, interruption latency, completion latency, and failure rate.

### Phase 1 — Remove artificial turn delays
- Revisit the 1,000 ms hearing silence clock and additional 500 ms commit delay.
- Avoid resetting a full silence clock unnecessarily after recognizer onend/restart.
- Use browser final results where reliable, while keeping a fallback policy for interim-only results.
- Introduce minimum utterance length and maximum utterance safety limits.
- Consider adaptive endpointing based on speech cadence, recent pause behavior and confidence, rather than fixed timers alone.
- Ensure short utterances do not incur the same delay as long, naturally-paused utterances.
- Treat endpointing changes as controlled experiments with tests and real microphone validation.

### Phase 2 — Streaming LLM in the live path
- Add a streaming response option to the gateway/voice-turn path.
- Keep the existing chat handler, context, memory, mood, and persona logic intact; refactor the generation boundary rather than bypassing Voxis.
- Stream tokens or text deltas to a sentence/phrase segmenter.
- Send completed, speech-safe segments to TTS without waiting for the entire answer.
- Handle cancellation, errors, tool-call pauses and final response persistence.
- Maintain coherent final transcript/chat storage even when audio delivery is interrupted.

### Phase 3 — Incremental TTS and audio delivery
- Replace the single joined-WAV response with an incremental audio stream or chunk queue.
- Begin synthesis and playback as soon as the first speakable segment is available.
- Preserve sentence prosody and allow small, configurable gaps between chunks.
- Keep Piper as a viable local backend; benchmark other engines separately, not as a prerequisite.
- Avoid unnecessary worker replacement. Consider a stable worker with per-request prosody where supported, or manage worker transitions explicitly and warm the next configuration if practical.
- Provide backpressure and queue cancellation so audio cannot accumulate after a user interrupts.

### Phase 4 — Dedicated voice service / browser independence
- Define a stable, versioned interface between voice I/O and Voxis (events for audio input, transcript updates, turn commit, output audio, cancel, status).
- Build a local voice service responsible for capture, VAD/endpointing, STT, streaming audio delivery and playback.
- Start with push-to-talk or a simple activation mode if needed; wake-word/always-listening behavior can follow after the pipeline is reliable.
- Keep a browser client as an optional control/visualization surface.
- Design the service to support future desktop/mobile clients without changing Voxis's brain.

### Phase 5 — Barge-in and reliability
- Detect speech during playback.
- Stop current playback immediately.
- Cancel the active LLM stream and TTS queue; ignore late packets using turn IDs.
- Transition back to listening without requiring a full session restart.
- Test interruption at several points: before first audio, during a sentence, between chunks, during tool calls, and after a completion.
- Define reconnect and recovery behavior for microphone, STT, gateway, TTS and playback failures.

## Candidate framework assessment

Treat frameworks as infrastructure candidates, not replacements for Voxis's reasoning/personality architecture.

- **Pipecat:** worth evaluating for pipelines, event handling, VAD/STT/TTS integration, transport and interruption patterns.
- **LiveKit Agents:** worth evaluating if transport/session infrastructure, realtime client connectivity or future multi-device/networked voice becomes important.
- **Custom lightweight local service:** may be the best low-overhead option if the requirements are primarily local microphone, VAD, STT, streaming generation, local TTS and playback. Avoid adopting a heavyweight framework unless it solves concrete problems.

The evaluation should compare local resource usage, Windows compatibility, ease of integrating existing Voxis APIs, interruption/cancellation, streaming audio, observability, offline capability, licensing and complexity.

## Non-goals / guardrails

- Do not replace the personality system, emotion engine, memory or Council of Echoes.
- Do not rebuild the entire chat/orchestration layer just to change audio transport.
- Do not switch TTS engines solely because of this audit; warm Piper is fast enough to remain in the baseline.
- Do not make unvalidated timing changes based only on fake-timer tests.
- Do not expose credentials or print API keys in diagnostics.
- Do not commit, restart, reconfigure or migrate production/runtime services as part of the proposal.

## Open questions for Aura and Grok

1. Should the first implementation be an incremental refactor of the current live-call path, or should we build a separate local voice service and gradually route calls to it?
2. Which endpointing strategy best handles natural pauses, interruptions, Chrome/Windows quirks and low-latency response without cutting users off?
3. Should Pipecat, LiveKit Agents or a small custom service be the initial prototype? What is the lowest-complexity option that fits Voxis's Windows/local-first goals?
4. What streaming interface should be shared among the LLM, segmenter, TTS, playback and turn controller?
5. How should cancellation, turn IDs, partial transcripts, tool calls and interrupted-response persistence be modeled?
6. What instrumentation and test matrix are essential before changing the live path?

## Proposed next step

Agree on Phase 0 instrumentation and Phase 1 endpointing experiments, then implement a feature-flagged streaming LLM-to-incremental-TTS path. Evaluate a dedicated voice service in parallel as a small prototype, rather than committing to a full rewrite before the streaming improvements are measured.

---
**Review request:** Aura and Grok — please critique this plan, identify architectural risks or missing components, and recommend a low-complexity implementation sequence. Separate measured facts from assumptions and proposed experiments.
