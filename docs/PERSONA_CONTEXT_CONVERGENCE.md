# Voxis Persona Context Convergence

**Status:** Source revalidation and architecture proposal; no runtime convergence implemented.
**Audit scope:** Current checkout at `/workspaces/Voxis`, branch `clean-main`, HEAD `0cafcae75db20ebb7f4c1086d445618993e26297`. Worktree contained pre-existing unstaged/untracked Vision changes; preserved.

## Executive summary

The current source supports one conversational inference path: authenticated text chat through `POST /chat`. It has a shared persona prompt package, policy/mode rules, optional user and persona memory, mood state, text history, and optional webcam images. The frontend's `liveChatState` and SSE events represent progressive updates from that chat request; they are **not** a live voice call.

Text-to-speech is a separate output operation over already-generated text. This checkout contains no live-call/realtime audio-input, WebRTC, audio conversation, or live-call model request path. Therefore:

- **Confirmed:** standard chat currently composes identity, policy, memory, history, mood, and modality context in its chat controller.
- **Confirmed:** no actual live-call path in this source was found to consume a shared context or to omit a safety contract.
- **Not verifiable:** persona/safety/memory parity between standard chat and a live-call pathway.
- **Implementation decision:** no shared-context code was added. Doing so without a second inference consumer would be architecture without a convergence effect; claiming parity or writing live-call parity tests would be false assurance.

The requested “completed Persona Pipeline Divergence Audit” was not found in the repository documentation. The current source was re-traced directly instead. The related [Vision implementation report](./VOXIS_VISION_IMPLEMENTATION.md) and [Vision payload audit](./VOXIS_VISION_INPUT_AUDIT.md) are not persona-pipeline divergence audits.

## Current source findings

| Concern | Current chat behavior | Live-call status |
|---|---|---|
| Persona identity | `buildPersonaPromptPackage()` in [llmService.js](../backend/services/llmService.js) assembles persona identity, traits, behavioral rules, voice/style guardrails, values, goals, research summary, emotion label, identity anchors, and continuity language. Chat invokes it once for the current turn. | No live-call consumer found. |
| Safety, policy, mode | [policyService.js](../backend/services/policyService.js) resolves active mode and age/safety profile. Missing/invalid user profiles fail closed to child-safe mode. Chat adds the mode prompt; Scientist mode may add evidence/citation/output-shape instructions. [modeResponseService.js](../backend/services/modeResponseService.js) also supplies kids-mode input blocking and reply simplification, and Scientist response validation/repair. | No live-call policy resolution or safety enforcement can be confirmed because there is no call path. |
| User context/preferences | Chat resolves the selected user profile and conditionally retrieves up to four relevant user memories. `user_memory` includes preference/fact types; profile settings include age band, default mode, safety/performance tier, narration, and supervision settings. There is no separate generalized preference service in the traced chat request. | No live-call user context consumer found. |
| Persona memory | Chat retrieves up to five relevant personality memories and passes them into the persona prompt package; important anchors and other memory classes have separate prompt treatment and budget limits. | No live-call retrieval found. |
| Emotional context | Chat calls `stepMoodDetailed()` before generation, updates stored mood, and adds a current mood prompt fragment. The mood engine can make an additional LLM adjudication request for ambiguous/manipulative input when enabled. The persona package also includes the saved mood label. | No call mood update or shared emotional-state behavior found. |
| History/continuity | Chat loads the ten most recent messages for the personality and includes them in the provider request. Periodic persona reconditioning adds `buildPersonaAnchor()` based on message count and creative-context cadence. | No call transcript, session continuity, or reconditioning path found. |
| History scoping | `getRecentChatMessages(personalityId, limit)` and `getChatMessages(personalityId, limit)` query by `personalityId`; they do not filter by the stored `userId`. Chat writes `userId`, but chat history retrieval and the history endpoint do not use it. If multiple user profiles share one persona, this can mix history across profiles. Verify intended semantics and scope before reusing this history in a call/session context. | Unknown; no call store exists here. |
| Vision/modality | Chat's current-turn capability prompt states whether actual frame data was attached to that request; selected JPEG frames are separately inserted in multimodal user content. The prompt does not establish that the configured provider/model supports or interpreted images. It says no audio input is supplied to chat. | No call audio/video capability declaration or frame path found. |
| Learning | After a non-Vision chat, the controller extracts personality memories from the user/assistant exchange and derives up to two user-memory candidates from text. Vision turns skip both learning paths; an explicit user-confirmed correction can save correction text. JSON responses schedule learning with `setImmediate`. In streamed chat, the final event is written before memory-learning work completes, but the stream's `done` event follows that work. | No call transcript-to-memory policy found. |
| Response delivery | Chat can stream tokens and debug/final events over HTTP SSE. The state named `liveChatState` in [App.jsx](../frontend/src/App.jsx) tracks that streamed HTTP chat response. Separate TTS receives generated text and voice settings and returns audio; it does not reason over user input or images. | No live conversational audio output path found. |
| Provider/model | Chat uses the generic configured `/chat/completions` client. Model-list discovery does not model image capability. | No call-specific provider or model path found. |

### Latency observations from source

Chat's pre-generation work includes policy resolution, recent history and mood handling. The mood engine can await an additional provider call for ambiguous turns. Personality memory retrieval and user-memory retrieval are awaited **sequentially**; when embeddings are configured, each may make an embedding request before ranking. This is a credible latency measurement target, but not proof that parallelizing or caching will improve actual end-to-end response time.

The response-generation call has `providerTurnMs` debug timing in the current worktree. It does not cover all pre-generation work or a nonexistent live-call path. TTS is requested separately after text generation (or on autoplay); its latency is output-delivery latency, not persona reasoning latency.

## Current architecture diagram

```mermaid
flowchart TD
  UI[ChatWindow: text + selected frames] --> APP[App handleSendMessage]
  APP --> API[POST /chat]
  API --> POLICY[Resolve user profile and mode]
  POLICY --> SAFETY[Kids input guard / policy rules]
  SAFETY --> HISTORY[Last 10 persona messages]
  HISTORY --> MOOD[Rule mood; optional LLM adjudication]
  MOOD --> RETRIEVE[Persona memory, then user memory]
  RETRIEVE --> CORE[buildPersonaPromptPackage]
  CORE --> ASSEMBLE[Mode, capability, vision, mood, history]
  ASSEMBLE --> LLM[Generic /chat/completions client]
  LLM --> SAVE[Persist text exchange; optional memory learning]
  SAVE --> UI
  UI -->|generated text only| TTS[TTS endpoint: cloud or Piper]

  CALL[Live-call inference path] -. not present in checkout .-> CONTRACT[No shared context consumer]
```

The diagram distinguishes streamed chat interaction from an actual live-call inference service. The UI's streamed updates do not imply audio capture or real-time voice conversation.

## Proposed shared persona context contract

Do not make the entire chat prompt string the shared abstraction. Use a typed, structured context result that separates stable persona/policy facts from modality-specific request material. Each active inference adapter should render that contract into its provider's prompt/message format. This preserves one persona foundation while allowing each modality to control transport, history window, streaming, and latency.

Illustrative contract (design proposal, not current code):

```ts
type PersonaContextContract = {
  schemaVersion: 1;
  persona: {
    id: number;
    identityPackage: string;
    revision?: string;
  };
  safety: {
    userId: number | null;
    ageBand: string;
    safetyTier: string;
    activeMode: "kids" | "scientist";
    modeRules: string[];
  };
  interaction: {
    channel: "chat" | "live_call";
    input: { text: boolean; audio: boolean; images: number };
    output: { text: boolean; audio: boolean };
    currentText?: string;
    currentTranscript?: string;
    images?: Array<{ data: string; capturedAt?: string }>;
  };
  continuity: {
    conversationId: string;
    messages: Array<{ role: "user" | "assistant"; content: string }>;
  };
  userContext: {
    relevantMemories: Array<{ type: string; content: string; relevance?: number }>;
    emotionalState?: { valence: number; arousal: number; dominance: number };
  };
  enrichment?: {
    activeGoal?: string;
    research?: string[];
  };
};
```

The contract is an internal, request-scoped value—not a new persistence format. It must not include camera frames in history or durable memory. Capability fields describe what the current request actually carries; they must not imply that a provider/model can interpret an attached image unless that capability has been separately verified.

### Context tiers and loading rules

| Tier | Include | Loading/privacy rule |
|---|---|---|
| **1 — Mandatory foundation** | Persona identity and core behavior; resolved safety policy and active mode; actual current modality/capabilities; current message/transcript; bounded, correctly scoped conversation continuity. | Resolve on every turn. Fail closed if policy/user context is invalid. No cache that can bypass current policy or user/session scope. |
| **2 — Contextual enrichment** | Relevant user preferences/memories, current emotional state, relevant persona memories, recent history, active goal. | Retrieve only for the current user/persona/conversation scope, cap counts/tokens, respect the existing Vision-memory boundary, and omit when irrelevant/unavailable. |
| **3 — Optional enrichment** | Deep retrieval, external research, extra analysis, expensive mood adjudication. | Run only when relevant and budget permits. It must not delay or weaken Tier 1 safety. Explicitly label missing optional context rather than inventing it. |

### Target architecture diagram

```mermaid
flowchart LR
  CHAT[Chat adapter] --> RESOLVE
  CALL[Live-call adapter<br/>only after source exists] --> RESOLVE
  RESOLVE[Request-scoped identity + fail-closed policy]
  RESOLVE --> BASE[Mandatory Tier 1 context]
  BASE --> ENRICH[Bounded, scoped Tier 2 enrichment]
  ENRICH --> OPT[Optional Tier 3 enrichment]
  OPT --> CONTRACT[PersonaContextContract]
  CONTRACT --> CHATRENDER[Chat renderer<br/>HTTP streaming + image parts]
  CONTRACT --> CALLRENDER[Call renderer<br/>audio/session mechanics]
  CHATRENDER --> CHATMODEL[Compatible chat model]
  CALLRENDER --> CALLMODEL[Call provider/model]
```

This is the desired dependency shape, not an assertion that the call adapter/provider exists. Shared contract construction cannot be completed or parity-tested until the actual live-call source is available.

## Safety and parity requirements for a future implementation

1. Keep user/mode resolution and mandatory safety instructions on the synchronous path for **each** input adapter. Optional-memory latency cannot weaken these requirements.
2. Share policy resolution and mode-rule data, but do not copy all chat prompt text into calls. A call adapter should render the same policy decisions in its own system-instruction or session-update format.
3. Keep modality facts request-specific: chat sends text and possibly selected stills, not audio input; a live call must report only audio/video modalities actually supplied to its model.
4. Preserve separate model/provider capability validation. An image attached to a request does not prove the configured model can interpret it.
5. Establish whether history is intentionally persona-global or user/profile/session scoped. Current retrieval is persona-only despite stored user IDs; do not broaden this behavior into a call transcript without a privacy/continuity decision.
6. Preserve current policy-specific postprocessing and validation (kids input block/simplification, Scientist evidence/output validation) in the appropriate adapter. A shared context contract alone is not a safety control; integration tests must prove every inference path invokes the policy gate.

No evidence in this checkout demonstrates a live-call safety bypass: there is no live-call inference path to audit. That does not establish safety of a live-call implementation outside this repository.

## Latency-conscious assembly proposal

- **Measure first:** record total request time and bounded stage durations for policy resolution, mood step/adjudication, persona-memory retrieval, user-memory retrieval, prompt assembly, model inference, and TTS. Do not log prompt contents, memories, transcripts, images, or credentials as timing telemetry.
- **Keep Tier 1 synchronous and cheap:** resolve policy and current capabilities every turn. Reuse the current persona prompt builder as the identity source rather than rebuilding it per modality.
- **Profile optional work:** memory retrieval currently performs optional embedding calls and chat awaits the two memory retrievals serially. If measurements show material latency, run independent retrievals concurrently with bounded timeouts and deterministic empty-context fallback; do not skip mandatory policy or use cross-user cached context.
- **Use targeted retrieval and budgets:** keep current small limits (persona memory 5, user memory 4, chat history 10) until measured evidence supports changes. Apply a total context budget and prioritize anchors/policy/recency over low-relevance enrichment.
- **Avoid premature context caches:** if later justified, cache only stable persona identity by persona revision. Never reuse user memories, mode/safety decisions, conversation state, or modality availability across users/sessions. Invalidate identity on every persona edit.
- **Keep learning off the response-critical path:** use an idempotent asynchronous learning contract after the response, with source modality, user/session scope, consent/policy, and text provenance. Do not persist raw frames or infer facts from unverified sensory input. Current chat-learning behavior is not uniform across stream/non-stream handling; validate user-visible stream completion before moving it.
- **No call latency claim yet:** the source contains no call-specific timing to optimize. Capture and model inference timings should be measured separately when the call implementation exists.

## Unified memory-learning contract proposal

Use one conceptual contract for eligible conversational evidence, not identical synchronous processing:

```text
LearningCandidate {
  source: chat | live_call;
  conversationScope: user + persona + conversation/session;
  evidence: user-provided text or explicitly consented transcript;
  modalitiesPresent: actual input modalities for that turn;
  policyDecision: resolved mode/safety outcome;
  eligibleMemoryKinds: user preference/fact, persona continuity, or none;
  idempotencyKey: stable per completed turn;
}
```

Current code does not provide this cross-modal record: chat personality-memory extraction uses a short text exchange and an LLM; user-memory extraction uses conservative text patterns, skips PII-like input, and is limited to two candidates. Both are skipped for Vision turns. No call transcript or learning policy exists here. A future adapter should submit eligible text/transcript only after the turn completes; avoid duplicate extraction, image-derived memory, and user/persona scope mixing. Do not introduce the contract until both consumers and consent/retention semantics are specified.

## Implementation changes and validation

### Changes made

- Added this architecture and source-revalidation document only.
- No source, configuration, dependency, runtime, branch, or history changes were made.
- Existing worktree changes listed at the start of this report were preserved.

### Tests

This change is documentation-only; no tests or builds were run. The required shared-context, policy-parity, live-call continuity, and learning-parity tests cannot be meaningfully authored or executed until a live-call request path exists. Existing chat and Vision tests were not changed.

## Remaining divergence and limitations

Intentional modality differences should remain: HTTP/SSE versus low-latency session transport, text versus audio I/O, image attachment rules, transcript/history mechanics, provider adapters, and TTS delivery. These should differ at the adapter/rendering layer, not by using unrelated persona identity or safety policy.

Not implemented or verifiable in this checkout:

- A live-call request path, model/provider, transcript store, or lifecycle.
- A common contract consumed by both chat and calls.
- Cross-modal memory learning or call/session history.
- Shared call mood updates, reconditioning, policy mode handling, or capability declarations.
- Runtime latency measurements or caching decisions for call operation.
- The history-scope decision needed before reusing persisted chat continuity across profiles.

**Next safe boundary:** provide/add the live-call implementation in this repository (or its authoritative source) and confirm intended conversation/history scope. Then map its existing controls and latency before adapting both entry points to a shared contract. Until then, implementing convergence code would not deliver verified parity.
