# Voxis Vision: persona context, frame discernment, and responsiveness

## Architecture findings

The current checkout has a standard text-chat route (`POST /chat`) and a separate text-to-speech route (`POST /personality/:id/tts`). It does **not** contain a live-call, WebRTC, realtime-audio conversation, audio-input, or live-call-with-video implementation. A report that a live call says it has no eyes therefore cannot be traced or fixed in this repository; the live-call client/server implementation and prompt path must be supplied to audit that behavior.

The existing chat identity is already assembled in one place: `buildPersonaPromptPackage()` in `backend/services/llmService.js`. Chat resolves the saved personality, retrieves personality memory and (when policy supplies a user) user memory, adds ten recent chat messages, adds the current mood and policy, and submits the result using the configured OpenAI-compatible chat-completions model. Voice/style guardrails are already part of the persona prompt package.

Vision chat uses that same package and chat history. The browser selects recent frames and submits them with the user's text. The chat controller adds a turn-specific vision instruction and sends image URLs in the final user message. Raw images are not stored in the chat log; memory extraction is skipped for vision turns. The optional explicit correction is text-only user memory.

TTS is not another persona-reasoning pipeline in this checkout: it receives already-generated text and the selected personality's name, saved speech style, research summary, and voice profile to synthesize audio. It does not retrieve conversation memory, accept audio input, attach images, or produce a new chat turn. The LLM model settings are shared for chat generation; TTS has separate engine/model settings.

Source search found no hardcoded “I cannot see”, “I don't have eyes”, or equivalent sensory disclaimer in the current chat, vision, or TTS paths. The actual discrepancy between chat and live calls remains unverified because live-call code is absent.

## Runtime capability awareness

`backend/services/interactionCapabilityService.js` adds a per-chat-turn capability statement:

- text input is available;
- audio is not supplied to the language model in this chat route;
- the language-model response is text (separate TTS may run afterward);
- the number of attached still images is stated, or the absence of images is explicit.

The prompt explicitly distinguishes supplied still frames from continuous vision and avoids asserting whether the camera is active. The capability statement is added to the existing chat pipeline; no second persona prompt builder was introduced. It cannot establish the capabilities of a live-call path that is not present here.

## Frame quality and selection

Frame capture remains browser-side and motion-gated. Immediately after JPEG encoding, the browser downsamples each frame to 96 x 72 pixels for inexpensive analysis. `frontend/src/lib/visionFrameQuality.js` calculates:

- luminance mean and dark/bright pixel ratios for exposure warnings;
- variance of the 4-neighbor Laplacian as a sharpness/blur heuristic;
- a 12 x 9 average-luminance fingerprint for redundancy comparison.

Quality scores are heuristic rankings, not model confidence or a guarantee of legibility. A frame is marked `ACCEPTED_WITH_WARNING` for blur, low light, or overexposure. A frame is `REJECTED` only when more than 98.5% of its pixels are near-black or near-white. Thresholds are initial defaults and need tuning on real camera samples.

The selector ranks non-rejected frames by quality, removes frames whose fingerprint mean absolute difference from an already selected frame is below 4 luminance levels, caps output at the existing three-frame limit, and restores chronological order before sending. If every candidate is rejected, it still sends the highest-ranked candidate as `LOW_QUALITY` instead of silently removing all visual context. Quality and selection labels appear on the retained-frame thumbnails and recent event list. The chat request contains only selected frame data URLs, not quality fingerprints or scores.

Retained frame cap, 45-second expiry, chat-gated delivery, backend per-frame/aggregate byte limits, and no raw-frame persistence are unchanged.

## Responsiveness

Current motion/capture timing is:

- sample a 64 x 48 motion image every 250 ms;
- require two consecutive samples over the 3.5% changed-pixel threshold;
- hold the detected-motion state for 2.5 seconds;
- capture at most one frame per second while motion remains detected.

The first frame is captured on the first sampling tick that observes motion, not after an additional one-second wait. The one-second interval limits subsequent frames. JPEG encoding and downscaled quality analysis are timed locally and surfaced as recent HUD events; the timestamps/fingerprints remain in browser memory and are not uploaded. The chat controller exposes `providerTurnMs` (generation including any provider retry) and selected `visionFramesAttached` count in existing debug data.

No motion timers were reduced without real latency measurements. No live-call audio buffering, provider response, or camera shutdown latency could be measured here. `MediaStreamTrack.stop()` is called directly on stop/disconnect; actual hardware indicator release may still be browser/driver dependent.

## Validation

Automated tests cover:

- capability instructions with and without attached frames, including text-chat audio capabilities;
- well-exposed detail, blur, underexposure, overexposure, malformed/clipped input;
- quality ranking, duplicate rejection, temporal ordering, fallback, and frame cap;
- existing image payload validation and multimodal formatting.

There is no frontend component-test harness configured. Pure browser quality and selection logic is tested with the existing backend Vitest installation; this does not replace camera/browser testing.

Manual browser checks still required:

1. Clear, blurry, dark, and overexposed webcam frames; confirm the HUD labels and selection behavior.
2. Similar repeated frames versus visibly changed frames; confirm deduplication retains temporal changes.
3. If all frames are low quality, confirm one best-effort frame remains selectable with a warning.
4. Permission denial, camera unplug/revocation, hide-while-armed, stop-while-hidden, refresh, and camera switching (device switching is not currently exposed).
5. Send multiple chats during the 45-second retention period; confirm selected images accompany each request and expire/clear as expected.
6. Ask a persona about the attached frames and verify uncertain details are described cautiously.
7. Audit the actual live-call implementation separately and compare its identity/capability instructions against the chat prompt.

## Limitations and deferred work

- Frame quality thresholds are heuristic, not validated against a labeled dataset; lighting and camera focus can change their usefulness.
- Quality evaluation cannot determine semantic relevance, subject identity, or whether a model will correctly interpret an image.
- Configured providers are OpenAI-compatible, but the application does not currently verify that the selected model accepts images. The HUD keeps this capability unverified.
- This repository has no continuous live-call perception pathway. Do not claim chat and live-call identity are unified until the live-call implementation is audited and tested.
- No generic multimodal event architecture, face recognition, automatic visual memory, continuous recording, or motion-triggered persona response was added.
