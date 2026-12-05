# Memory Architecture Coverage Audit

Status: Slice 8 baseline audit complete. The owner-approved Phase 11A implementation update is recorded below.

## Approved Implementation Update — 2026-12-05

The following changes supersede the corresponding baseline findings below:

- New conversational memories are scoped to a persona/user pair. Explicit user-global preferences are supported separately; legacy broad-scope records remain stored as `legacy_unscoped` and are excluded from conversational retrieval.
- `sourceOccurredAt` now propagates through candidate and durable memory records and is rendered in persona/user memory prompt sections when known. Persistence and promotion timestamps are not substituted for unknown source time.
- Autonomous cognition reads and writes within the active persona/user scope.
- Production visual-memory promotion passes through `memory_candidates` with vision modality, scope and source time.
- Text and voice share scoped persona/user retrieval, its warning-and-degrade failure policy, and construction of user-memory, visual-memory and working-vision prompt sections.
- Text and voice now also receive the same ordered persona-preference and user-emotional-profile sections through the shared section builder.
- Both channels now call one shared preparation service for scoped persona/user retrieval, raw-history and visual relevance gates, working-vision retrieval, prompt-section construction, and raw-history formatting.
- Identity resolution now follows current-turn explicit correction, then profile display name, then scoped learned identity memory. A correction does not mutate the user profile.
- New interaction-learned persona preferences are scoped to `(personalityId, userId)`; explicit preferences remain persona-global. Existing learned rows without user provenance remain quarantined as `legacy_unscoped`, while existing explicit rows are classified as persona-global. Management listing can still inspect quarantined records.
- Preference retrieval and lifecycle mutations use the active user's scope. Anonymous turns do not retrieve or update learned preferences.
- Focused verification after these changes: 13 backend test files passed, 125 tests passed. The full backend run passed 934 tests and retained the 13 unrelated baseline/environment failures documented in the implementation log.

The remaining audit sections describe the original pre-implementation baseline except where superseded above. Remaining gaps include the still-descriptive canonical snapshot, channel-specific policy/history/mood/delivery context, and no UI/tooling for explicitly reassigning legacy rows.

## Executive Summary

Voxis has working persistence and retrieval for persona memories, user memories, chat history, visual observations, persona preferences, user-context state, and per-user mood. Automatic persona and user-memory extraction also passes through the Slice 7 candidate boundary in the normal text and voice post-turn flows.

This is not yet one end-to-end memory architecture. These stores have separate schemas, scopes, lifecycle rules, retrieval policies, and prompt builders. The canonical turn snapshot captures the resulting values but remains descriptive: the controllers still resolve retrieval and assemble prompts independently.

The most consequential verified gaps are:

1. **Memory scope permits cross-chat sharing.** `user_memory` is account-scoped and can be retrieved by every persona used by that account; `personality_memory` and persona preferences are persona-scoped and can be shared across users of that persona. This differs from chat history, mood and user-context state, which use persona/user or session scopes. The owner requirement is that models must not share memories across their separate chat sessions; the exact scope boundary (per persona-user pair versus per conversation session) must be settled in the orchestrator design.
2. **Memory timestamps do not establish when knowledge was acquired.** Durable rows and candidates have creation/update timestamps, but the memory contract does not consistently preserve a source/acquisition timestamp or make that time available with the injected fact. A database insert or promotion time is not necessarily when the model learned the fact.
3. **Prompt parity is incomplete.** Text explicitly injects persona-preference and user-emotional-profile sections; voice does not. Voice still uses persona preferences while computing mood, so this is not a total loss of preference behavior, but the prompt contracts differ.
4. **Vision memory bypasses the candidate boundary.** Qualified working observations are copied directly into `personality_memory` by `createVisionMemoryCandidate()`, despite its name. These rows are not sent through `memory_candidates`, and the inserted personality-memory row has no expiry set.
5. **Candidate review is configuration-dependent.** `VOXIS_EXPERIMENT_MEMORY_REVIEW` is off unless enabled. With review on, pending candidates are not ordinary retrieval results; with it off, candidates are compatibility-promoted into durable stores.
6. **Failure behavior differs by channel.** Voice logs and degrades several retrieval errors to empty context; text often lets the same retrieval reject the turn. Raw-history lookup is caught and replaced with `[]` in both paths.
7. **Identity has multiple sources.** Profile display name and durable identity memory are separate. A newly stated name is staged after the turn; while review mode is enabled it will not be retrieved until approved.

## Scope and Method

This is a code-path audit, not a policy or data-retention redesign. The matrix distinguishes code that exists from behavior verified through actual read/write call paths and tests. The audit covered database schemas and migrations, models/services, text and voice preparation, post-turn extraction, visual-memory paths, and focused tests.

## Store and Lifecycle Inventory

| Domain | Durable representation and scope | Write/capture path | Read/injection path | Lifecycle notes |
|---|---|---|---|---|
| Persona facts | `personality_memory`, scoped to `personalityId` and therefore shared across users of that persona | LLM extraction from the user/assistant turn by `writeExtractedPersonalityMemories()` | `getRelevantPersonalityMemory()`; then persona prompt assembly | Candidate review is default-off. Optional memory-layer governance supports working/recent/long-term, expiry and supersession, but this governance is flag-controlled. Legacy rows may have no lifecycle metadata. Current scope is broader than an isolated persona-user chat session. |
| User facts and identity | `user_memory`, scoped to account `userId` and therefore potentially shared across all personas used by that account | Deterministic message extraction in `userMemoryService`; manual memory CRUD also writes directly | `getRelevantUserMemory()`; identity and high-importance anchors precede ranked facts; injected by `buildUserMemoryPromptSection()` | Candidate review is default-off. No equivalent user-memory layer/expiry/supersession lifecycle was found. New identity candidates only become retrievable after promotion. Current scope is broader than a persona-specific chat session. |
| Candidate staging | `memory_candidates`, scoped by target type/id, type and normalized content | Shared `stageMemoryCandidate()` for normal persona/user extraction | Not queried by regular memory retrieval | Supports pending, promotion-failed, approved, rejected and compatibility states. Candidate creation time is recorded, but it does not by itself identify when the source knowledge was acquired. Review mode stages without durable promotion; disabled review mode preserves compatibility promotion. The implementation log records no approval UI. |
| Raw conversation recall | `chat_messages`, scoped by `(personalityId, userId)`; embeddings indexed separately | Canonical text/voice history persistence; chat-message embeddings are generated asynchronously | Recent history (10 messages) is used for prompt/mood context; raw search is gated by `isPersonalQuery()` and limited to 3 results | The two channels use the same authoritative transcript store. Raw recall depends on searchable embedded rows, so recently persisted messages may not yet be available to semantic recall. |
| Structured visual memory | `vision_media` and `vision_observation_records`, scoped by user and persona | Attached frames are captured into structured observations | `retrieveRelevantWorkingVisionObservations()` scores against current topic, goals, open loops and persona facts | Working observations and media default to one-hour expiry. Relevance can create a separate persona-memory row; see the bypass finding below. |
| Legacy/approved visual memory | `visual_observations`, scoped by user and persona | Explicitly approved observations and automatic visual events | `retrieveVisualObservations()` uses lexical/optional semantic retrieval; section builder marks them as potentially stale | Automatic events have 30-day expiry; approved rows may have no expiry. This remains a separate store and lifecycle from structured working observations. |
| Persona emotional preferences | `persona_preferences`, scoped by persona | Preference extraction and explicit preference updates | Text injects a dedicated preference prompt section. Text and voice both match preferences during mood stepping. | Separate from `personality_memory` and the candidate lifecycle; preference matching can reinforce trigger counts. |
| User context model | JSON in `user_context_models`, scoped by persona plus user/session key | `runUserContextTurn()` records affect-derived topics, stated likes/dislikes, turn patterns and time signals | Theory-of-mind/adaptation context for the current turn | This is an adaptive user model, not the same as durable user facts. Its flags can disable the individual layers. |
| Mood and appraisal | `personality_user_mood` for signed-in persona/user pairs; persona mood fallback for anonymous turns | Shared mood stepping updates VAD, drift, residue and history | Mood prompt material, speech mood and canonical context | Text and voice use the same mood engine, through different controller entry points. It is evolving state, not a user-memory store. |
| Council/cognitive records | `memory_council_reviews`, `memory_decisions`, `cognitive_reviews`, `cognitive_influence_records` | Optional dual-regulator/cognitive services | Applied only through their feature-gated paths | Feature switches default off. These records are governance/influence metadata, not ordinary conversational memory. |
| Profile and persona configuration | User profile fields and persona configuration in their respective models | Profile/persona settings and edits | Display name, mode/policy, goals, traits and persona prompt context | These are authoritative configuration inputs, not learned memories. Profile display name is supplied separately from durable identity memory. |

## Coverage Matrix

| Capability | Coverage | Evidence and limitation |
|---|---|---|
| Capture persona facts from a completed exchange | Present | Text and voice call `writeExtractedPersonalityMemories()` after the response; extracted facts pass through the candidate service. |
| Capture explicit user facts, preferences, goals and names | Present, bounded | `extractUserMemoriesFromMessage()` uses deterministic patterns, privacy filtering and a per-message cap. It does not cover every natural-language expression. |
| Preserve extraction provenance and review status | Present for candidate-based extraction | Candidate rows record modality, turn id, extractor and lifecycle. Vision-derived persona-memory rows do not use this boundary. |
| Separate pending candidates from retrievable memory | Present for candidate-backed paths | Standard retrieval reads `personality_memory` or `user_memory`, not `memory_candidates`. Vision-derived rows are a material exception. |
| Update, approve, reject or delete durable memory | Partial | Memory CRUD and candidate lifecycle services exist. The implementation log identifies no candidate approval UI; user-memory lifecycle is less expressive than persona memory lifecycle. |
| Retrieve relevant persona and user memory | Present | Both channels request 5 persona facts and 4 user facts. User retrieval can add identity/high-importance anchors in addition to the ranked limit. |
| Gate retrieval by relevance | Partial | Visual memory is conditionally retrieved and raw recall runs only for personal queries. Persona and user-memory retrieval still run for every ordinary turn. |
| Parallelize independent retrieval | Present | Both preparation paths use `Promise.all` for persona/user/visual/raw-history retrieval, with channel-specific error handling. |
| Inject relevant memory into prompts | Present, not equivalent | Both inject persona/user/visual/working-vision/raw-history context. Text additionally injects persona preferences and a user emotional profile section. |
| Preserve user/persona ownership | Present on the main paths | Chat, user memory, visual memory and canonical history use user/persona scope. Anonymous chat remains keyed by `(personalityId, null)`, as previously documented. |
| Isolate memories to the model's chat session | Missing / scope decision required | `user_memory` is keyed only by `userId`, while `personality_memory` and `persona_preferences` are keyed only by `personalityId`. Therefore user facts can cross personas for one account, and persona facts/preferences can cross users of one persona. Chat transcripts, mood and user-context state have narrower scopes. |
| Preserve when a memory was acquired | Partial | Memory and candidate rows have database creation/update timestamps, and chat messages have `createdAt`; there is no consistent acquisition/source timestamp contract carried from source turn through candidate, durable memory, retrieval and prompt injection. |
| Keep text and voice context operationally unified | Partial | `createCanonicalTurnContext()` and parity tests compare resolved shared snapshots. Controllers still perform preparation and prompt assembly independently. |
| Make retrieval failure behavior consistent | Missing | Voice catches and logs several retrieval failures then proceeds empty; text has uncaught persona/user/visual retrieval failures. Raw-history retrieval silently degrades to empty in both. |
| Track end-to-end latency and calls | Partial | Existing turn-performance instrumentation records appraisal, retrieval and preparation measurements. It does not itself guarantee comparable end-to-end baselines or identical prompt contents. |

## Verified Text and Voice Differences

Both `chatController` and `internalChatController`:

- Resolve the same canonical persona/user history scope and use 10 recent messages.
- Retrieve 5 persona memories, 4 user memories, and, when applicable, up to 3 raw-history turns.
- Run persona, user, visual and raw-history retrieval concurrently.
- Gate raw history on personal-query detection and visual retrieval on the visual-retrieval policy.
- Build the shared canonical context snapshot from resolved values.

Differences that remain observable:

- Text adds `buildPersonaPreferencesPromptSection()` and `buildUserEmotionalProfileSection()` to the model messages. Voice’s internal message builder does not. Voice does use persona preferences in `advanceTurnMood()`, so the preference signal may affect affect/mood even though the same explicit preference context is not injected.
- Text does not catch persona-memory, user-memory or legacy visual-memory retrieval errors at the retrieval boundary. Voice catches and logs these errors and continues with empty values. Working-vision retrieval is also caught only in voice.
- Raw-history errors are caught and converted to an empty list in both channels, without a warning at these call sites.
- Text obtains the prompt display name from the authenticated request’s user object; voice looks it up from the local user profile. Durable identity memory is a distinct source in both.
- `canonicalTurnPreparationParity.test.js` checks equality of shared snapshot values with mocked retrieval results. It does not compare the final text and voice model-message arrays, prompt sections, or failure behavior.

## Gaps and Risks for Owner Review

### 1. Memory scope can cross separate chat sessions

The current stores do not share one isolation boundary. `user_memory` uses only `userId`, so memories learned while talking to one persona can be retrieved while talking to another persona under the same account. `personality_memory` and `persona_preferences` use only `personalityId`, so those records can be reused across different users' conversations with that persona. In contrast, canonical chat history is scoped by `(personalityId, userId)`, mood by persona/user, and user-context state by persona plus user/session key.

The user requirement is that models keep their own memory and do not share context with each other's chat sessions. The memory orchestrator must enforce an explicit scope key consistently across extraction, candidate deduplication, persistence, retrieval, approval, and injection. Whether the boundary is per `(personalityId, userId)` pair or per individual conversation session remains a design decision; do not silently assume either. This also needs a migration/backfill policy for existing account-wide user memories and persona-wide facts/preferences, because changing retrieval scope without assigning ownership could hide or misattribute existing records.

### 2. Acquisition time is not consistently preserved

`createdAt`/`updatedAt` timestamps exist on durable stores, and candidate rows record candidate creation/resolution time. These timestamps describe persistence or lifecycle events, not necessarily when the user expressed the fact or when the model first learned it. Candidate provenance carries a source turn ID but not a uniform source-event timestamp; retrieval and prompt sections do not consistently expose an acquisition time either.

The orchestrator should define and preserve an explicit acquisition/source timestamp from the originating message or observation, distinguish it from row creation, update, and approval timestamps, and make the relevant time available to retrieval and prompt assembly. This enables temporal interpretation and helps resolve changed or stale facts without treating a later promotion as newly learned knowledge.

### 3. Vision-derived memory bypasses candidate review and expiry

`retrieveRelevantWorkingVisionObservations()` can call `createVisionMemoryCandidate()`. That function writes directly to `personality_memory` with `layer = 'working'`, `sourceType = 'vision'`, and no `expiresAt`; it does not call `stageMemoryCandidate()`. Thus the human-review boundary for ordinary persona facts does not cover this path, and the copied row is not governed by the one-hour expiry on the source working observation. When memory-layer governance is disabled (the default), that copied row can continue to participate in ordinary persona-memory retrieval. This needs an explicit owner decision before changing behavior because automatic visual-memory persistence may be intentional.

### 4. Shared snapshot does not yet enforce a shared prompt contract

The parity test establishes that text and voice resolve equivalent shared context data under its fixtures. It does not show that they inject the same sections or use the same fallback policy. The missing preference and emotional-profile sections in voice are the clearest verified prompt difference.

### 5. Identity authority and timing are split

The profile display name is separate from `user_memory`. The explicit “my name is …” extractor stages an importance-10 identity candidate after the current turn. If review is enabled, the candidate remains unavailable to `getRelevantUserMemory()` until promoted; the profile name can still be supplied separately. No shared precedence/reconciliation rule between profile and remembered identity was found.

### 6. Lifecycle guarantees differ by store

Persona memory supports optional layer/expiry/review metadata; user memory relies on enable/edit/delete and relevance ranking; candidate state is separate; visual working records expire while their copied persona-memory counterparts may not. Preference, user-context and mood stores each have their own update semantics. A global statement that “memory expires” or “memory is reviewed” would therefore be inaccurate.

### 7. Retrieval cost and failure policy are not aligned

Persona and user-memory lookups run on every ordinary turn even when the message appears unrelated. Independent retrievals are already parallelized, but exceptions have different user-visible consequences by channel. Raw recall uses a silent empty fallback, which makes an unavailable recall indistinguishable from no matching history.

## Existing Tests and What They Establish

- [canonicalTurnPreparationParity.test.js](../../backend/tests/canonicalTurnPreparationParity.test.js): exercises actual text and voice preparation entry points and compares the shared context snapshot; retrieval and prompt-building dependencies are mocked.
- [canonicalTurnContract.test.js](../../backend/tests/canonicalTurnContract.test.js): validates the shared contract and snapshot behavior, not end-to-end prompt equivalence.
- [memoryRetrieval.test.js](../../backend/tests/memoryRetrieval.test.js) and [userMemoryModel.test.js](../../backend/tests/userMemoryModel.test.js): cover ranking/anchors for their respective durable stores.
- [userMemoryService.test.js](../../backend/tests/userMemoryService.test.js): covers deterministic candidate extraction and prompt formatting.
- [visualMemoryService.test.js](../../backend/tests/visualMemoryService.test.js): covers structured visual observation retrieval, relevance, and related behavior.
- Candidate lifecycle and concurrency coverage is documented in the Phase 10 section of the [Conversational Architecture Implementation Log](../CONVERSATIONAL_ARCHITECTURE_IMPLEMENTATION_LOG.md).
- [chatHistoryScope.test.js](../../backend/tests/chatHistoryScope.test.js): covers user/persona history isolation and scoped history reads.

These tests support the behavior described above; they do not prove a single operational turn pipeline or full prompt/error parity.

## Recommendations Before Phase 11

1. Define the memory isolation scope (persona-user pair or conversation session) and apply it consistently to all reads/writes, candidate duplicate identity and approvals. Specify how existing broad-scope memories will be assigned, retained, or withheld during migration.
2. Preserve distinct timestamps for source/acquisition, database creation/update, and candidate approval/promotion; carry the source timestamp through retrieval and prompt context.
3. Treat the canonical context as the single source for retrieval outputs, while preserving channel-specific delivery and transport behavior.
4. Decide whether vision-derived long-term persona memory requires review, expiry, or an explicit exception; route it through the agreed lifecycle rather than leaving this implicit.
5. Define identity precedence between profile display name, approved user identity memory and current-turn corrections, including review-mode timing.
6. Make prompt section selection and retrieval-failure policy explicit in the shared turn preparation contract; retain intentional channel-only sections as declared differences.
7. Keep retrieval gates conservative and measurable. Do not change what can be stored or what a persona means as part of a performance-only change.
8. Extend parity tests to compare scope isolation, source-timestamp propagation, assembled model-message sections and defined failure/degradation outcomes, not only snapshot equality.

No Phase 11 implementation, schema change, or memory behavior change was made as part of this audit.
