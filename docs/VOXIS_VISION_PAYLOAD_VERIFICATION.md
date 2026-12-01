# Voxis Vision Payload Verification

**Audit date:** 2026-12-01
**Method:** Static code inspection only. No camera, runtime configuration, provider request, external API, or credentials were accessed.

## 1. Repository and worktree safety

- **Repository:** `/workspaces/Voxis`
- **Active branch:** `clean-main`
- **HEAD:** `0cafcae75db20ebb7f4c1086d445618993e26297`
- **Worktree relation:** This is the same integration checkout previously used for Voxis: both the absolute repository path and branch match. It is not a separate workspace.
- **Staged changes at audit start:** none.
- **Unstaged tracked files:** `backend/controllers/chatController.js`, `frontend/src/components/ChatWindow.jsx`, `frontend/src/components/VisionCapture.jsx`, and `frontend/src/components/VisionHud.jsx`.
- **Untracked files at audit start:** `backend/services/interactionCapabilityService.js`, `backend/tests/interactionCapabilityService.test.js`, `backend/tests/visionFrameQuality.test.js`, `docs/VOXIS_VISION_IMPLEMENTATION.md`, `docs/VOXIS_VISION_INPUT_AUDIT.md`, and `frontend/src/lib/visionFrameQuality.js`.

The recent capability/frame-discernment work is in the existing unstaged and untracked worktree, not staged or committed at the recorded HEAD. The existing base HUD/capture work is in the checked-out baseline, with the files above further modified in the worktree. No branch or worktree state was changed by this audit. This report is the only file created for the task.

## 2. Exact image transmission path

1. **Capture and encode — `frontend/src/components/VisionCapture.jsx`:** the browser captures webcam video to a canvas at up to 640 px wide, then calls `toDataURL("image/jpeg", 0.5)`. The resulting value is a `data:image/jpeg;base64,...` string. The 96 x 72 quality-analysis copy is separate; its score and fingerprint are not part of the chat payload.
2. **Select — `frontend/src/components/ChatWindow.jsx`:** immediately before sending, expired frames are removed, then `selectVisionFrames(...).selected` is mapped to each frame's `dataUrl`. The resulting array is passed to the existing `onSend` callback. This is the actual frame-selection path, not only a HUD preview.
3. **Browser request — `frontend/src/App.jsx`:** `handleSendMessage` POSTs JSON to `/chat`; the body includes `message` and `visionFrames: vision.visionFrames || []`. The request serializes the selected data URL strings as JSON, not multipart or raw binary content.
4. **Validate and build user content — `backend/controllers/chatController.js` and `backend/services/visionInputService.js`:** the controller calls `validateVisionFrames`, then the final user message uses `buildVisionUserContent(message, visionFrames)`. For frames, it produces:

   ```json
   [
     { "type": "text", "text": "What do you see?" },
     {
       "type": "image_url",
       "image_url": {
         "url": "data:image/jpeg;base64,<JPEG_BYTES>"
       }
     }
   ]
   ```

   The builder passes the data URL string through without decoding, resizing, recompressing, or replacing it with a textual description. Backend validation caps frames at three, each at 450 KiB, and total image bytes at 1 MiB. The `/chat` JSON parser has a 2 MiB limit in `backend/server.js`.
5. **Prompt assembly — `backend/controllers/chatController.js`:** the main request includes the normal persona/system/history context, a per-turn capability statement, and a vision-context system instruction when validated frames are present. Those text messages say that frames are attached and give behavioral instructions; they do not contain a generated scene description, OCR, detections, quality score, or image caption.
6. **Provider call — `backend/services/llmService.js`:** the service serializes `{ model, messages, temperature }` and POSTs to `${baseUrl}/chat/completions`. Streaming adds `stream: true`. There is no image-stripping or image-to-text conversion step between the controller's message and this `JSON.stringify`.

### What this proves

**CONFIRMED from code:** when a selected frame reaches the ordinary `/chat` generation path and passes validation, Voxis constructs an outbound provider request body containing its JPEG base64 data URL under a user-message `image_url.url` field. The `visionFramesAttached` debug flag is the validated frame count; it is not proof of provider receipt or model interpretation.

**NOT CONFIRMED:** no network capture or provider-side trace was performed. Code inspection alone cannot establish that the remote endpoint received, accepted, decoded, or used the image.

## 3. Provider-by-provider behavior

There are no distinct generation adapters per provider. The provider entries in `backend/services/providerDiscoveryService.js` supply a provider/base URL and model list behavior. Generation for each uses the same generic OpenAI-compatible client in `backend/services/llmService.js`.

| Provider in Voxis settings | Generation request Voxis constructs | Provider/model vision support established by this checkout? | Code-level issue/limit |
|---|---|---|---|
| OpenAI | POST `${baseUrl}/chat/completions`; OpenAI-style message content array containing `image_url.url` data URL | No | The endpoint and model are configurable; no capability check is run. |
| Groq | Same OpenAI-style chat-completions request | No | No separate adapter or image capability check. |
| OpenRouter | Same request; adds `HTTP-Referer` and `X-Title` headers | No | Rate-limit model fallback can select another listed model without checking image support. |
| Together | Same OpenAI-style chat-completions request | No | No separate adapter or image capability check. |
| Mistral | Same OpenAI-style chat-completions request | No | No separate adapter or image capability check. |
| Anthropic | Same generic `/chat/completions` request and message format | No | Model discovery uses `x-api-key` and `anthropic-version`, but generation uses generic bearer authorization and does not translate images to a provider-specific request format. Model discovery does not validate generation compatibility. |
| Custom OpenAI-Compatible | Same request to the configured base URL | No | Depends on the custom endpoint's compatibility and the chosen model; neither is verified by Voxis. |

`normalizeModelList` in `providerDiscoveryService.js` keeps model `id`, `name`, and `isFree`; `sanitizeModels` in `settingsModel.js` stores those fields. Neither records image/vision capability. The generic generation endpoint is `/chat/completions`, not a separate Voxis vision service or a provider-specific image endpoint. Whether that endpoint accepts multimodal content depends on the configured service/model; this repository does not establish it.

The Anthropic configuration is a notable format/auth consistency gap: discovery and chat generation do not use the same auth/header strategy, and generation does not contain an Anthropic-specific message adapter. This is evidence of what Voxis sends, not proof of how any endpoint responds.

## 4. Selection, transforms, and payload inclusion

`selectVisionFrames` in `frontend/src/lib/visionFrameQuality.js` is directly wired into `ChatWindow`'s send handler. It sorts candidates by heuristic quality, suppresses near-duplicates, returns selected frames chronologically, and caps the result. Rejected frames are skipped if usable candidates exist; if all candidates are rejected, the best available candidate is sent with `LOW_QUALITY` status. Frames without a `dataUrl` cannot be selected.

Thus, selection does determine which data URLs enter `App.jsx`'s request. The quality-analysis thumbnail, score, and fingerprint are not transmitted. The selected full-size JPEG data URL is.

The backend's strict prefix/base64/size validation rejects invalid/oversized input with an error; it does not intentionally convert it to text or silently strip the data URL. Validation does not decode the JPEG or prove it contains valid image pixels.

## 5. Model perception, fallback, and failure cases

### Model support and interpretation

- **CONFIRMED:** model discovery and selection do not check image-input support.
- **UNKNOWN:** active provider/model, deployment proxy behavior, and whether a selected model interprets the image.
- A model name or successful `/models` listing does not prove that the chat endpoint accepts this multimodal payload. A plausible visual reply alone also does not prove the image was used.

### Fallbacks and paths that do not send frames

1. **No selected frames:** expiry, empty buffer, absent `dataUrl`, or duplicate filtering can leave no frame to send. The backend then builds a text-only user message. The quality selector's all-rejected fallback normally keeps one best candidate rather than discarding every low-quality frame.
2. **Kids-mode safety block:** `chatController.js` can return a safety response before constructing the model request. In that case the supplied frames are not sent to an LLM.
3. **HTTP/provider errors:** `llmService.js` maps provider failures to errors. Non-429 errors are not converted to a text-only request by its model-fallback loop; they propagate to the chat error path. Therefore an unsupported-image rejection is not intentionally downgraded by this code.
4. **Model fallback on rate limit:** both streaming and non-streaming generation retry the same `messages` against listed alternatives when a 429 occurs. The image parts remain in those messages, but the list is not vision-filtered. A fallback model might not support image input; whether it rejects or ignores the image is unknown.
5. **Controller rate-limit recovery:** after model fallbacks are exhausted on 429, the controller builds a shorter request and reattaches the image parts to the retry user message. That retry omits the normal per-turn capability and vision-context system instructions. If the reduced retry is also rate-limited, Voxis returns a local fallback response without successful image interpretation.
6. **Scientist-mode repair:** if a response fails the mode's structural validation, a secondary `generateChatCompletion` request is built from policy/contract instructions and a repair prompt containing the draft reply. That second call does not attach the original frames; the draft may already reflect the initial image-bearing call, but the repair model call itself is text-only.
7. **Successful but ungrounded provider response:** Voxis reads returned text and has no check for whether the provider/model consumed the image. A provider could reject, ignore, or mishandle the image according to its own behavior; code cannot distinguish silent ignoring from genuine visual inference.

No separate image captioner/OCR model was found, and there is no deliberate image-to-text downgrade in the generation adapter.

## 6. Minimal safe verification procedure

Do not use real private camera footage for this test. Use a synthetic or printed card with a freshly randomized pattern of colored geometric shapes and a random short token.

### A. Verify Voxis constructs the outgoing image-bearing request (no external API)

In an isolated test harness, stub/mock the provider-boundary `fetch` used by `llmService.js` and submit a synthetic JPEG test frame through the existing chat message-building path. Assert in memory that:

- the request URL ends in `/chat/completions`;
- the parsed JSON has the expected model field;
- the final user message contains an `image_url.url` beginning with `data:image/jpeg;base64,`;
- decoding the data URL in memory yields the synthetic test JPEG (or matching digest);
- no image bytes, base64 string, auth header, or API credential are printed or persisted.

This proves the client/adapter constructs and hands the payload to its HTTP boundary, but does not prove an external provider accepted or interpreted it.

### B. Verify actual model interpretation (external call; requires approval)

After confirming the active model is documented/configured as image-capable, perform one explicitly approved call with only the synthetic pattern. Ask a question whose answer depends on the randomized arrangement/token, and ensure the answer is not present in the prompt or chat history. Repeat without attaching the image as a negative control. Do not log request bodies or credentials. A correct answer to the randomized visual detail, alongside the local payload assertion, is practical end-to-end evidence for that particular provider/model and configuration only.

No instrumentation was added and no provider call was made for this audit.

## 7. Remaining limitations

- This is a static trace; provider receipt and semantic image interpretation remain unverified.
- Active runtime provider/model were not inspected, and no credentials or runtime database values were read.
- Vision support is not modeled or enforced for selected/fallback models.
- Provider-specific generation compatibility—especially the Anthropic path—requires a non-invasive approved runtime test before drawing conclusions about actual service behavior.
- No live-call/realtime image pathway was found in the current repository; this report covers the standard chat flow.
- The new report is untracked like the existing in-progress audit work. No source, configuration, dependency, branch, or history changes were made.
