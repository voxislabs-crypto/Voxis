# Visual Memory Phase 0 Findings

## Inference boundary

- `VisionCapture` requests camera video in the browser, selects and JPEG-encodes frames client-side, and keeps pending frames in frontend state. It does not retain image files.
- The existing chat path validates JPEG data URLs and turns them into OpenAI-compatible `image_url` message parts. Chat image requests go through the currently configured LLM endpoint.
- Visual Memory sends only the selected frame to the authenticated `/api/visual-memory/draft` route. The backend validates the frame and sends a short, image-only prompt plus that JPEG to the currently configured model at its configured chat-completions endpoint. It does not include chat history in this draft request.
- The model capability check is a conservative provider/model-name heuristic, not proof of actual image understanding. Unknown or text-only models are rejected before the request. Draft generation disables model and provider fallback, so an image is not silently retried against another model or endpoint.
- The request body contains a base64 JPEG (maximum 450 KB for this one-frame request) and the prompt. The selected provider receives the image when the configured endpoint is remote; a locally configured endpoint keeps inference local. Voxis does not store the image.

## Local verification and limitations

- No Ollama executable or local Ollama server was available during this implementation.
- No live model inference was performed. The runtime LLM configuration and credentials were unavailable in this workspace, so whether the selected endpoint is local or remote cannot be established here. No image was sent to a provider.
- Automated tests use a synthetic JPEG data URL and mocked model responses. They verify request construction, explicit selected-model behavior, and refusal to switch providers; they do not prove that a live model interprets image contents correctly.

## Existing memory and approval boundary

- Existing persona and user memories are stored in SQLite and have distinct ownership paths. Visual observations use a separate SQLite table scoped by authenticated user ID and persona ID.
- A draft exists only in the browser until the user edits, approves, and saves it. Approval is required by the API before a row is created. The persisted record contains approved text, the original model draft, source metadata, and timestamps; it contains no image.
- Chat retrieval is lexical and limited to matching observations owned by the current user for the active persona. Retrieved notes are labeled as user-approved, untrusted context.
- The UI supports rejecting an unsaved draft and deleting saved observations. Deleting a persona also removes its associated visual observations.

Live semantic verification remains an exit criterion for the inference boundary; it must be done only with the user's configured provider or a deliberately selected local vision model.

## Capability resolution

The existing `visionCompatibilityService` remains the enforcement boundary. Its resolver checks exact records in this order:

1. Voxis's verified local registry.
2. Explicit input-modality or vision-support fields returned by the selected provider's model catalog and retained with the selected model configuration.
3. Exact model IDs in the bundled official-provider catalog.
4. Model-name heuristics, which can add a low-confidence hint but always resolve to `unknown`.

Only verified `supported` records authorize image input. Provider metadata must be explicit, fresh, from the selected provider, and come from its trusted endpoint; a custom-compatible endpoint cannot self-authorize. Explicit text-only provider metadata resolves to `unsupported`; provider metadata older than 30 days and bundled records older than 180 days are not trusted. Missing, ambiguous, expired, or unrecognized metadata falls through to the next source and otherwise resolves to `unknown`, which remains blocked. Provider metadata resolutions are cached in-process for one hour and retain provider, model ID, source, confidence, and verification time.

The local records currently cite official OpenAI model pages; the bundled catalog cites the official [OpenAI model catalog](https://developers.openai.com/api/docs/models), [Anthropic vision guide](https://platform.claude.com/docs/en/build-with-claude/vision), [Gemini image-understanding guide](https://aistudio.google.com/docs/image-understanding), and [Ollama vision guide](https://docs.ollama.com/capabilities/vision). The resolver does not fetch arbitrary webpages or make a separate discovery request during chat.
