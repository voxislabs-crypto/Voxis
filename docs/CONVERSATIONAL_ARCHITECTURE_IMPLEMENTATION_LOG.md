# Conversational Architecture Implementation Log

## Phase 1: Voice Policy, Turn Integrity, and Stream Fallback

Status: implemented; awaiting owner review before history unification.

### Changes

- Voice turn preparation resolves the user's persisted persona mode and applies Kids or Scientist policy. Unsafe Kids input receives the existing safety redirect; Kids replies are simplified, and structured Scientist replies are validated/repaired before streaming or speech.
- Public voice input rejects system-role messages and ignores caller-supplied `extraContext`. Explicit interim transcripts are rejected. Authentication and owned-persona checks remain on the existing route.
- Tracked turns atomically claim their unique turn ID and persist finalized user input at acceptance. Repeated IDs return conflict; IDs owned by another user cannot be reused.
- Both production voice-turn routes require `deliveryTracking: true` and a valid stable `turnId` before entering the voice handler. Untracked compatibility is isolated to the internal-auth-only `/voice-turn/legacy` route and is disabled unless `VOXIS_ENABLE_LEGACY_UNTRACKED_VOICE_TURNS=true` is explicitly configured.
- `voice_delivery_turns` now records generated text separately from acknowledged assistant history, plus accepted/generated/queued/partial and terminal turn states. Assistant history still contains only acknowledged segments.
- Stream fallback is allowed before output, but stops after any token is emitted. Cancellation during fallback propagates without another retry. Barge-in and teardown use distinct abort reasons at the browser adapter boundary.
- The prior interrupted-turn test now explicitly enables the reality overlay it asserts. The repository `.env` intentionally disables that overlay, which explained the prior failure.

### Interfaces and Files

- `internalChatController` exports `finalizeInternalVoiceReply`; voice turns now use policy-aware buffered finalization when Kids safety/simplification or structured Scientist validation requires it.
- `voiceDeliveryStore` adds `hasTurn`, `setStatus`, and `recordGeneratedText`. Additive SQLite columns: `turnStatus` and `generatedText`.
- `runProgressiveSpeechTurn` returns accumulated `generatedText` and explicit cancellation reasons. The phone brain adapter accepts `abort(reason)`.
- The internal route retains an explicitly gated legacy endpoint for callers that cannot yet provide tracked turn IDs; normal authenticated and internal voice routes cannot bypass accepted-input, idempotency, or delivery accounting.
- Changed implementation: `backend/controllers/internalChatController.js`, `backend/controllers/voiceTurnController.js`, `backend/db/db.js`, `backend/models/voiceDeliveryModel.js`, `backend/services/llmService.js`, `backend/services/voiceTurnStream.js`, `frontend/src/components/ChatWindow.jsx`, `frontend/src/voice/live-call/phoneBrainAdapter.js`.
- Added or updated tests: `backend/tests/internalChatController.test.js`, `backend/tests/voiceTurn.test.js`, `backend/tests/voiceDeliveryModel.test.js`, `backend/tests/llmService.test.js`, `backend/tests/voiceTurnStream.test.js`, `frontend/src/voice/live-call/__tests__/phoneBrainAdapter.test.js`.

### Verification

- Focused backend phase-one suites, including mandatory route-tracking and legacy-gate coverage: 91/91 passed.
- All frontend live-call Node tests: 86/86 passed.
- Frontend production build: passed; existing Vite deprecation, index script, and chunk-size warnings remain.
- `get_errors`: no diagnostics in edited source or test files. `git diff --check`: clean.
- Full backend suite: 789 passed, 13 failed across unrelated existing drive-reader/chat fixtures (8), voice-clone timeout (1), Piper environment (1), persona identity fixture (1), auth environment (1), and guide voice asset (1). The previously failing voice policy test passes when its required overlay configuration is explicit.

### Deferred

No authoritative-history migration, client-history merge removal, orchestrator extraction, or memory/preference lifecycle changes were made. These are the next architectural phase and remain paused for owner review.

## Phase 2: Canonical Conversation History

Status: implemented; awaiting owner review before orchestrator extraction or memory-parity redesign.

### Changes

- Established `(personalityId, userId)` as the explicit authoritative conversation scope. `userId = null` represents anonymous history, isolated by persona and null user rather than by a future session key.
- Added `getCanonicalChatHistory` and `getCanonicalChatHistoryCount` in `chatModel` for scoped server reads and counts.
- Text chat prompt, mood, safety, turn-count, and history-endpoint reads now use persona-plus-user `chat_messages` rows.
- Voice turn preparation and streaming rebuild prompt history from `chat_messages`; stale, divergent, or duplicate client prior messages are ignored.
- Voice delivery remains bookkeeping. Accepted user rows and partial/completed assistant rows stay in `chat_messages`; `voice_delivery_turns` retains delivery state and generated text separately.
- Tracked voice acceptance refreshes prepared history after inserting the accepted user row. Legacy untracked voice compatibility does not create a competing transcript store.

### Changed Files

- `backend/models/chatModel.js`
- `backend/controllers/chatController.js`
- `backend/controllers/internalChatController.js`
- `backend/controllers/voiceTurnController.js`
- `backend/services/cognitionLoopService.js`
- `backend/tests/chatHistoryScope.test.js`
- `backend/tests/voiceTurn.test.js`
- `backend/tests/chatAuthorization.test.js`
- `backend/tests/cognitionLoopService.test.js`

### Verification

- Focused text/voice/internal history suites: 49/49 passed.
- Relevant backend chat, voice, delivery, LLM, stream, raw-recall, and cognition suites: 112/112 passed.
- Frontend live-call Node suite: 86/86 passed.
- Frontend production build: passed; existing Vite deprecation, external script, and chunk-size warnings remain.
- Source diagnostics: no errors in changed source or test files.
- `git diff --check`: clean.

### Final 2026-12-03 Verification

- Focused command: `cd backend && npx vitest run tests/chatHistoryScope.test.js tests/cognitionLoopService.test.js tests/internalChatController.test.js tests/voiceTurn.test.js tests/chatAuthorization.test.js` — 5 files passed, 65 tests passed, 0 failures.
- Broader command: `cd backend && npx vitest run tests/chatAuthorization.test.js tests/chatHistoryScope.test.js tests/cognitionLoopService.test.js tests/internalChatController.test.js tests/voiceTurn.test.js tests/voiceDeliveryModel.test.js tests/llmService.test.js tests/voiceTurnStream.test.js tests/fishChatBatch.test.js tests/soproChatRouting.test.js tests/userContextTurn.test.js tests/responseStrategy.test.js` — 12 files passed, 132 tests passed, 0 failures.
- Frontend command: `node --test frontend/src/voice/live-call/__tests__/*.test.js` — 86 tests passed, 0 failures.
- Frontend build: `npm run build` — passed in 1.58 seconds; existing Vite deprecation, external script, and chunk-size warnings remain.
- Source diagnostics: no errors in changed source/test files.
- `git diff --check`: clean.

### Final 2026-12-04 Verification

- Focused command: `cd /workspaces/Voxis/backend && npx vitest run tests/chatHistoryScope.test.js tests/cognitionLoopService.test.js tests/internalChatController.test.js tests/voiceTurn.test.js tests/chatAuthorization.test.js` — 5 files passed, 65 tests passed, 0 failures.
- Broader command: `cd /workspaces/Voxis/backend && npx vitest run tests/chatAuthorization.test.js tests/chatHistoryScope.test.js tests/cognitionLoopService.test.js tests/internalChatController.test.js tests/voiceTurn.test.js tests/voiceDeliveryModel.test.js tests/llmService.test.js tests/voiceTurnStream.test.js tests/fishChatBatch.test.js tests/soproChatRouting.test.js tests/userContextTurn.test.js tests/responseStrategy.test.js` — 12 files passed, 132 tests passed, 0 failures.
- Frontend command: `cd /workspaces/Voxis && node --test frontend/src/voice/live-call/__tests__/*.test.js` — 86 tests passed, 0 failures.
- Frontend command: `cd /workspaces/Voxis && npm run build` — passed in 1.83 seconds. Existing Vite deprecation, `/voxis-config.js` module-script, and chunk-size warnings remain.
- Source diagnostics for `chatController.js` and `chatAuthorization.test.js`: no errors. `git diff --check` on the outstanding Phase 2 files: clean.

### Migration and Compatibility

- No SQLite migration was required. Existing `chat_messages.userId` and `deliveryStatus` columns are sufficient.
- Existing persona-wide helper APIs remain available for unrelated compatibility and sibling/lineage reads. Conversational prompt and history paths use the explicit `(personalityId, userId)` scope.
- The authenticated public history endpoint now reads only the signed-in local user's persona history.

### Review Corrections

- Fixed `personaOpenerHandler` by declaring `userScopedId` before the first `getRecentChatMessagesForUser(personalityId, userScopedId, 1)` call. Added authenticated opener coverage in `chatAuthorization.test.js`, proving the handler queries `(24, 7, 1)` rather than an uninitialized scope.
- Removed the residual voice `mergeVoiceHistory()` path. Production JSON and streaming voice payloads now carry only the normalized current transcript; prompt history is rebuilt exclusively from `getRecentChatMessagesForUser(personalityId, userId, 10)` and interruption context is preserved separately.
- User-scoped text reads now cover opener/ad-hoc history, Kids safety history, normal mood/history preparation, count isolation, public history retrieval, and raw recall. Anonymous rows remain keyed by `(personalityId, null)`.
- `searchRawChatHistory(personalityId, userId, query, limit)` now scopes candidate rows and paired assistant replies by the same `(personalityId, userId)` scope.
- The cognition loop no longer reads a persona-wide chat window. It enumerates distinct `chat_messages.userId` scopes and processes each `(personalityId, userId)` scope independently.
- Caller-supplied voice system-role messages remain rejected explicitly at both JSON and streaming entry points even though client history is no longer merged.

### Remaining Persona-Wide Production Call

- [chatController.js](backend/controllers/chatController.js): `getChatMessages(sibling.id, 80)` collects first assistant lines for siblings sharing a persona name in `collectHistoricOpenerLines`. This is persona-lineage opener deduplication, not normal conversational history, memory retrieval, mood context, or a turn prompt. It has no cross-user transcript recall.
- Persona-wide `getRecentChatMessages`, `getChatMessages`, and `getChatMessageCount` helper definitions remain in [chatModel.js](backend/models/chatModel.js), but no production call site uses them for text or voice conversational state.

### Unresolved Risks

- Anonymous text and voice sessions share rows keyed only by `(personalityId, null)`; a future session-key migration would be needed for stronger anonymous isolation.
- Persona lineage and sibling opener reads remain separate from canonical conversational turn history.
- `PersonaTurnOrchestrator` extraction and memory/preference lifecycle redesign are not started.

## Phase 3: Canonical Turn Context Parity

Status: implemented for the shared preparation context; awaiting owner review. Not committed.

### Changes

- Defined a shared immutable context shape for policy, canonical conversation history and raw recall, affect and appraisal/carryover, persona/user memory, visual observations and attached-frame count, temporal context, cognition, and shared vision-question capability.
- Separated canonical identity (`personalityId`, `ownerId`, and scoped key) from shared context. Channel and turn ID remain distinct in turn metadata; voice interruption reconciliation stays in `channelContext` and is excluded from parity comparisons.
- Text chat now creates its snapshot after policy, mood, memory, vision, temporal, interaction-core, and response-strategy preparation have resolved. Internal/voice preparation maps its corresponding resolved values into the same shared context builder and continues to reuse the existing voice `turnId`.
- Added an integration parity test that runs ordinary text chat through `chatHandler` and voice through `prepareInternalChatTurn()`, with deterministic model/persistence boundaries and the real shared context builder. It compares independently resolved shared contexts and excludes channel metadata.
- The independent test caught and corrected an omitted policy argument in the internal snapshot adapter.
- Guide turns remain outside this persona turn contract. Text web/drive operations and voice delivery/playback remain channel-specific; no persistence, history ownership, interruption, or delivery behavior was changed.
- Context is cloned before freezing so snapshot immutability does not freeze objects still owned by the active pipeline. `deepFreeze()` now traverses already-frozen parents and handles cycles.

### Changed Files

- `backend/types/canonicalTurnContract.js`
- `backend/controllers/chatController.js`
- `backend/controllers/internalChatController.js`
- `backend/tests/canonicalTurnContract.test.js`
- `backend/tests/canonicalTurnParity.test.js`
- `backend/tests/canonicalTurnPreparationParity.test.js`
- `backend/tests/internalChatController.test.js`

### Verification

- Focused command: `cd /workspaces/Voxis/backend && npx vitest run tests/canonicalTurnContract.test.js tests/canonicalTurnParity.test.js tests/canonicalTurnPreparationParity.test.js tests/internalChatController.test.js tests/voiceTurn.test.js tests/chatAuthorization.test.js` — 6 files passed, 63 tests passed.
- Frontend command: `node --test frontend/src/voice/live-call/__tests__/*.test.js frontend/src/voice/__tests__/*.test.js` — 88 tests passed.
- Frontend build: `npm run build` — passed; existing Vite deprecation, external `/voxis-config.js`, and chunk-size warnings remain.
- Source diagnostics: no errors in changed source/test files. Final `git diff --check`: clean.
- Full backend command: `cd /workspaces/Voxis/backend && npx vitest run` — 835 passed, 13 failed across 7 files. The failures are the existing 8 drive-reader/chat fixture failures, one voice-clone timeout, one Piper command/environment failure, one missing Reginald persona fixture, one auth environment failure, and one Guide voice asset failure.
- The prior stashed comparison also reported the same 13 failures, but it used default `git stash -q`, which does not include untracked files. Treat it as a comparison with tracked worktree edits stashed, not as a pristine `HEAD` baseline run.

### Deferred

- The snapshot remains descriptive: controllers still own their respective preparation and execution, chat history remains owned by existing persistence paths, and voice delivery acknowledgments remain owned by `voiceDeliveryModel`.
- Making the canonical snapshot operational, extracting a turn orchestrator, and unifying additional channel-specific capabilities are not part of this phase.

## Phase 4: Canonical Response and Delivery Contract, Slice 1

Status: implemented as an additive contract; awaiting owner review. Not committed.

### Mapping Findings

- Text uses SSE events, with `final` carrying the reply and `done` ending the stream. Text persistence is created alongside the terminal response path and is not a per-segment ledger.
- Voice uses NDJSON envelopes for text, audio, synthesis-completion, terminal, and cancellation events. The delivery ledger separately tracks segments, acknowledgments, generated text, persistence IDs, and terminal status.
- Shared response fields are `turnId`, normalized content, text segments, generation status, and delivery lifecycle. Channel-specific fields remain in `channelMetadata`; transport payloads keep existing semantics with only an additive `response` field.
- Generation status and delivery status are independent: generation may complete while playback acknowledgement remains partial.

### Changes

- Added `backend/types/canonicalResponseContract.js` with immutable normalized text/audio/SFX data and separate generation/delivery states.
- Text `final` payloads now include the canonical response representation.
- Voice `turn_complete`, `cancelled`, and `error` payloads now include the canonical response representation.
- Existing SSE framing, NDJSON framing, acknowledged-segment tracking, barge-in, interruption reconciliation, playback cancellation, and delivery persistence are unchanged.
- Added focused normal text, normal voice, interrupted/partial voice, and invalid-state tests.

### Verification

- Focused command: `cd /workspaces/Voxis/backend && npx vitest run tests/canonicalResponseContract.test.js tests/canonicalTurnContract.test.js` — 2 files passed, 11 tests passed.
- Syntax checks: text and voice controller/stream files pass `node --check`.
- `git diff --check` is clean.

### Deferred

- No transport adapter migration, acknowledgement migration, or changes to `chat_messages` or memory extraction.
- Existing voice cancellation, acknowledgement, and persistence behavior remains owned by `voiceTurnStream.js` and `voiceDeliveryModel`.

## Phase 5: Canonical Response Contract, Text Adapter (Slice 2)

Status: implemented as a text-only adapter; awaiting owner review. Not committed.

### Mapping Findings

- Text generation currently resolves `utterancePlan.rawText`, `utterancePlan.displayText`, performance and reply metadata, then constructs one `responsePayload` for SSE `final` or JSON fallback.
- Existing text transport uses SSE events `final` and `done`, plus `error` from `stream.fail()`. Non-streaming text uses JSON fallback.
- Text persistence and memory extraction occur on the existing timeline around terminal response emission. This slice does not move or change those operations.

### Changes

- Added `backend/types/canonicalTextResponseAdapter.js` to construct completed and failed/cancelled canonical text responses, then translate them into existing SSE payload shapes.
- Updated `chatController.js` so text normal responses are built through the canonical text adapter and translated to the existing `final`, `done`, JSON fallback, and `error` payload semantics.
- Added normal text, error/cancellation, and shared-field assertions to `backend/tests/canonicalResponseContract.test.js`.
- Voice code and delivery tests were not modified.

### Verification

- Focused command: `cd /workspaces/Voxis/backend && npx vitest run tests/canonicalResponseContract.test.js tests/canonicalTurnContract.test.js tests/canonicalTurnPreparationParity.test.js tests/voiceTurnStream.test.js tests/voiceTurn.test.js tests/voiceDeliveryModel.test.js` — 6 files passed, 66 tests passed.
- Syntax checks: text adapter and text controller pass `node --check`.
- Editor diagnostics: no errors in changed source/test files.
- `git diff --check` is clean.

### Deferred

- No frontend changes, voice changes, transport unification, or `chat_messages` semantic changes.
- Streaming text and JSON fallback retain their existing payload shapes; the canonical object is additive to the existing text response payload.

## Phase 6: Canonical Response Contract, Voice Adapter (Slice 3)

Status: implemented as a voice-only adapter; awaiting owner review. Not committed.

### Mapping Findings

- Voice generation resolves text into speech segments, syntheses audio, captures optional SFX timelines, emits NDJSON text/audio/segment-complete events, and ends through `turn_complete`, `cancelled`, or `error`.
- `voiceDeliveryModel` separately owns segment registration, acknowledgement indexes, generated text, partial/complete assistant history, and terminal status. It was not modified.
- Interruption and client-disconnect cancellation are handled in `voiceTurnStream.js` and reconciled by the existing voice turn controller before or during delivery.

### Changes

- Added `backend/types/canonicalVoiceResponseAdapter.js` for canonical voice terminal assembly and normalized text, audio, and SFX segment collection.
- Updated `voiceTurnStream.js` to collect voice segments through the adapter and translate terminal responses into the existing NDJSON terminal payload with an additive `response` field.
- Existing NDJSON envelope fields, sequence numbers, queue behavior, event names, persistence calls, and delivery ledger calls remain unchanged.
- Added normal and interrupted/partial canonical voice assertions to `canonicalResponseContract.test.js`, plus direct normal and cancelled terminal assertions in `voiceTurnStream.test.js`.

### Verification

- Focused command: `cd /workspaces/Voxis/backend && npx vitest run tests/canonicalResponseContract.test.js tests/canonicalTurnContract.test.js tests/canonicalTurnPreparationParity.test.js tests/voiceTurnStream.test.js tests/voiceTurn.test.js tests/voiceDeliveryModel.test.js tests/voiceSessionCompare.test.js` — 7 files passed, 77 tests passed.
- Syntax checks: voice adapter and voice stream pass `node --check`.
- Editor diagnostics: no errors in changed source/test files.
- `git diff --check` is clean.

### Deferred

- No text changes, frontend changes, transport unification, acknowledgement migration, ledger migration, or playback changes.
- Existing voice delivery acknowledgement and interruption behavior remains owned by `voiceTurnStream.js`, `voiceTurnController.js`, and `voiceDeliveryModel`.

## Phase 7: Canonical Delivery Orchestration (Slice 4)

Status: implemented with text-only adaptation; awaiting owner review. Not committed.

### Mapping Findings

- Text completion occurs at SSE `final`, SSE `done`, JSON fallback, and `stream.fail()` error framing. Persistence and memory work retain their existing positions around response construction.
- Voice completion occurs at NDJSON `turn_complete`, `cancelled`, and `error`, with acknowledged-segment completion owned separately by `voiceDeliveryModel`.
- The shared coordinator is channel-neutral: it decides generation and delivery terminal states without writing SSE, NDJSON, persistence, or playback state.

### Changes

- Added `backend/services/deliveryCoordinator.js` with named lifecycle creation and transition rules for complete, partial, cancelled/interrupted, failed, and aborted turns.
- Updated `canonicalTextResponseAdapter.js` so completed and terminal text responses obtain generation/delivery status from the coordinator.
- Updated `chatController.js` to reuse the coordinated canonical response from the existing text `responsePayload` for SSE `final`, rather than constructing a second response object.
- Added `backend/tests/deliveryCoordinator.test.js` for lifecycle rules and text SSE final/done payload parity.
- Voice transport, delivery ledger, acknowledgement, and playback code were not changed in this slice.

### Verification

- Focused command: `cd /workspaces/Voxis/backend && npx vitest run tests/deliveryCoordinator.test.js tests/canonicalResponseContract.test.js tests/canonicalTurnContract.test.js tests/canonicalTurnPreparationParity.test.js tests/voiceTurnStream.test.js tests/voiceTurn.test.js tests/voiceDeliveryModel.test.js` — 7 files passed, 73 tests passed.
- Syntax checks: coordinator, text adapter, and text controller pass `node --check`.
- Editor diagnostics: no errors in changed source/test files.
- `git diff --check` is clean.

### Deferred

- Voice is still a parallel canonical producer and is not yet routed through the shared coordinator.
- No transport or ledger migration, frontend changes, or `chat_messages` timing changes.

## Phase 8: Canonical Delivery Orchestration, Voice Adapter (Slice 5)

Status: implemented with voice terminal and ledger status routed through the coordinator; awaiting owner review. Not committed.

### Mapping Findings

- Voice terminal completion occurs in `voiceTurnStream.js` through `turn_complete`, `cancelled`, and `error`; acknowledged-segment completion remains separately owned by `voiceDeliveryModel`.
- Delivery-ledger terminal status in `voiceTurnController.js` previously selected interrupted, aborted, cancelled, or failed directly. It now receives the equivalent status from the shared coordinator.
- NDJSON event names and envelopes, ledger writes, acknowledgement handling, barge-in, and playback queue behavior remain unchanged.

### Changes

- Updated `canonicalVoiceResponseAdapter.js` so normal, interrupted, cancelled, and error terminal responses resolve generation/delivery status through `resolveDeliveryLifecycle()`.
- Updated `voiceTurnController.js` so terminal ledger status is derived from the coordinator before `voiceDeliveryStore.setStatus()` is called.
- Extended `deliveryCoordinator.test.js` with normal, interrupted, cancelled, and partial-error voice terminal cases.
- Text SSE construction and transport were not changed in this slice.

### Verification

- Focused command: `cd /workspaces/Voxis/backend && npx vitest run tests/deliveryCoordinator.test.js tests/canonicalResponseContract.test.js tests/canonicalTurnContract.test.js tests/canonicalTurnPreparationParity.test.js tests/voiceTurnStream.test.js tests/voiceTurn.test.js tests/voiceDeliveryModel.test.js` — 7 files passed, 74 tests passed.
- Syntax checks: voice adapter and voice controller pass `node --check`.
- Editor diagnostics: no errors in changed source/test files.
- `git diff --check` is clean.

### Deferred

- No text changes, NDJSON envelope changes, ledger schema changes, acknowledgement semantic changes, frontend changes, or playback changes.
- Existing acknowledgement and partial-history behavior remains owned by `voiceDeliveryModel`.

## Phase 9: Unified Delivery Status Observation (Slice 6)

Status: implemented as a read-only observation service; awaiting owner review. Not committed.

### Mapping Findings

- Durable text evidence is `chat_messages.deliveryStatus`; text SSE runtime evidence is `final`, `done`, `error`, and `cancelled`, but transport events are not durable persistence proof.
- Durable voice evidence is `voice_delivery_turns` plus `chat_messages` assistant persistence. Voice NDJSON terminal events are runtime evidence only.
- Text chat rows do not store the canonical turn ID, so text observation requires an explicit durable `chatMessageId` rather than guessing by content or timing.

### Changes

- Added `backend/services/deliveryObservationService.js` with a database-injectable, read-only observer factory and default production observers.
- Snapshots separate generation, delivery, acknowledgement, and persistence fields, each with source/evidence status and an observation timestamp.
- Missing sources and text/voice runtime evidence remain explicit as `unknown` or `missing`; the observer does not infer a definitive state from incomplete evidence.
- Added `backend/tests/deliveryObservationService.test.js` covering text normal/partial/interrupted/cancelled, voice normal/partial/interrupted/cancelled, missing evidence, and record immutability.
- No observer call mutates chat messages, voice delivery rows, acknowledgements, or lifecycle state.

### Verification

- Initial semantic-correction run: 1 observer file failed, 5 files passed; 9 observer cases failed due to a local `generationFinished` variable omission.
- Final focused command: `cd /workspaces/Voxis/backend && npx vitest run tests/deliveryObservationService.test.js tests/deliveryCoordinator.test.js tests/canonicalResponseContract.test.js tests/voiceTurnStream.test.js tests/voiceTurn.test.js tests/voiceDeliveryModel.test.js` — 6 files passed, 85 tests passed.
- Syntax checks: observer and observer tests pass `node --check`.
- Editor diagnostics: no errors in changed source/test files.
- `git diff --check` is clean.

### Semantic Correction Pass

- Text SSE `done` and `final` no longer imply client delivery; text delivery is `not_observable` and acknowledgement is `not_observable`.
- Text persistence normalizes only `complete` and `partial`; unrecognized or missing values remain `unknown` while preserving raw `deliveryStatus` evidence.
- Added `evidenceConsistency`: `consistent`, `conflicting`, `incomplete`, or `unavailable`.
- Voice segment JSON is preserved as an evidence error instead of being silently parsed as an empty array.
- Voice acknowledgements require a valid segment array and count; positive acknowledgement with zero segments, over-count acknowledgement, and malformed JSON become invalid or unavailable rather than complete.
- Voice ledger statuses are explicitly normalized, with raw status preserved and unknown statuses mapped to `unknown`.
- Conflicting runtime terminal evidence versus durable ledger state is explicitly reported as `conflicting`.
- Read-only verification now compares complete chat and ledger rows before and after observation.
- Second semantic pass tightened unknown text persistence to `incomplete` consistency and acknowledgement counts to integer-only validation.
- Final text correction: runtime cancellation with durable partial persistence is `consistent`, without converting cancellation into rollback; text SSE `error` normalizes delivery to `failed` while runtime evidence retains the raw `error` event name.
- Final voice normalization correction: ledger status lookup uses an own-property check, inherited names such as `constructor` normalize to `unknown`, and voice assistant persistence lookup requires `chat_messages.role = 'assistant'`.

### Deferred

- No transport unification, second ledger, frontend changes, playback changes, or persistence schema changes.
- Runtime SSE/NDJSON remains advisory evidence until corroborated by authoritative durable records.

## Phase 10: Unified Memory Candidate Boundary (Slice 7)

Status: implemented; awaiting final review. Not committed.

### Implementation

- Added an immutable `MemoryCandidate` contract for persona/user candidates with target identity, source modality/turn, extractor provenance, nullable confidence, evidence summary, lifecycle, and timestamps.
- Added an additive `memory_candidates` SQLite table and indexes for target/status, scoped duplicate identity, and source turn.
- Added candidate model and staging/approval service. Pending and rejected candidates live outside ordinary persona/user memory retrieval.
- Default-off compatibility mode preserves existing synchronous persona/user upserts. Review mode stages candidates without durable promotion.
- Promotions use `BEGIN IMMEDIATE`, conditional lifecycle updates, affected-row checks, and post-commit best-effort embedding refresh.
- Approval derives identity from the authenticated server context and validates persona ownership or user-target ownership.
- Text and voice post-turn extraction now pass candidate source modality and turn ID through the shared boundary.
- No transport, delivery, visual-memory, frontend, or dual-regulator behavior was changed.

### Verification

- Candidate service suite: 27 tests passed.
- Text/voice and memory regressions: 8 files passed, 88 tests passed.
- Text chat/candidate suites: 3 files passed, 31 tests passed.
- Syntax checks and editor diagnostics passed for the contract, model, service, extraction integrations, and tests.
- `git diff --check` passed.

### Lifecycle and Failure Semantics

- Compatibility mode remains default-off and uses existing synchronous persona/user upserts.
- `compatibility_bypassed` is distinct from human `approved` and records legacy promotion separately.
- Review mode stages pending candidates and never executes direct legacy promotion.
- Promotion uses `BEGIN IMMEDIATE`, conditional lifecycle updates, and affected-row checks.
- Promotion failure rolls back the SQL transaction, records `promotion_failed` separately when possible, and reports failure-state recording loss explicitly.
- Embedding generation is post-commit and best-effort, including compatibility staging-failure fallback.
- Duplicate lookup excludes rejected and compatibility_failed candidates, while pending, promotion_failed, approved, and compatibility_bypassed candidates retain scoped duplicate identity.
- Approval rereads the candidate after `BEGIN IMMEDIATE`, revalidates lifecycle and target identity, reuses durable duplicates, and returns approved candidates idempotently.
- Independent SQLite connection tests verify competing approvals and approval-versus-rejection behavior.
- Administrator approval requires the persona target to exist; missing targets remain unauthorized even for admin actors.
- Missing voice/source turn provenance is stored as SQL NULL instead of a fabricated unknown turn ID.
- Memory type is normalized and included in candidate and durable duplicate identity; identical content with different memory types remains distinct.
- Genuine overlapping tests use independent Node processes with separate SQLite connections; a parent-controlled readiness barrier releases both imported production services together for competing approvals and approval-versus-rejection races.
- Concurrent process bootstrap now tolerates duplicate-column migration races by rechecking schema state after failed `ALTER TABLE` attempts.
- Candidate and durable memory memoryType values are normalized to lowercase and identity checks include target type, target ID, memory type, and normalized content.

### Deferred

- No approval route or frontend UI was added.
- `compatibility_failed` recovery is reportable but not self-healing.
- Existing council architecture is unchanged.
- Raw conversation excerpts are not stored; source turn ID and concise evidence summary are the defaults.

## Slice 8: Memory Architecture Coverage Audit

Status: audit complete; awaiting owner review before Phase 11. No implementation changes.

### Findings

- Persona memory, user memory, candidate staging, chat history, visual observations, preferences, user-context state, mood and dual-regulator metadata are distinct stores with different scope and lifecycle semantics.
- Text and voice retrieve comparable shared data and create canonical context snapshots, but the snapshots remain descriptive; prompt assembly and retrieval failure behavior are still controller-specific.
- Text explicitly injects persona-preference and user-emotional-profile sections that the voice prompt does not. Both channels still use persona preferences during mood stepping.
- Qualified working-vision observations can create direct `personality_memory` rows through `createVisionMemoryCandidate()` rather than the Slice 7 candidate lifecycle. These rows have no expiry set, unlike the one-hour working observation/media records.
- Candidate review is controlled by `VOXIS_EXPERIMENT_MEMORY_REVIEW`, which defaults off. Pending candidates are not ordinary retrieval results.
- See [Memory Architecture Coverage Audit](architecture/MEMORY_ARCHITECTURE_COVERAGE_AUDIT.md) for the coverage matrix, channel comparison, tests and recommendations.

### Deferred

- No Phase 11 orchestration, memory lifecycle, prompt parity, retrieval policy, schema, or migration changes were started.
- Owner review is required before deciding whether the vision-memory candidate exception and profile-versus-memory identity precedence should change.

## Phase 11A: Memory Scope and Provenance Contracts

Status: scoped memory contracts and shared memory-context preparation implemented; common memory/preference prompt sections are now shared. The canonical turn orchestrator and complete prompt parity remain deferred.

### Decisions and Changes

- New conversational persona memories use `(personalityId, userId)` scope. New user memories use the same pair; explicitly classified user-global preferences use `user_global`.
- Existing broad-scope rows are retained and assigned the additive `legacy_unscoped` default. They are excluded from conversational retrieval and are not automatically copied or reassigned.
- Added `sourceOccurredAt` to candidate and durable memory rows. Candidate promotion and retrieval preserve this separately from database creation/update and candidate resolution times; prompt memory sections render it as “learned” only when the source timestamp exists.
- Candidate duplicate identity includes scope. Added a new scoped duplicate index instead of relying on the legacy index name, which would not be recreated by `CREATE INDEX IF NOT EXISTS` on existing databases. Added a persona/user-scope retrieval index.
- Candidate scope validation now permits explicit user-global candidates only when the target is that user. Preference learning writes those records to `user_memory`; ordinary extracted user memories remain persona-user scoped.
- Autonomous cognition reads and writes its private thoughts, open loops, feedback and delivery records within the active persona/user pair. Identity resolution uses user-global plus the active persona’s user memory.
- Production visual-memory promotion now stages through `memory_candidates` with vision modality, persona-user scope and the observation source timestamp.
- Added `turnMemoryContextService` for concurrent persona/user memory retrieval, common failure degradation with explicit warnings, and shared user/visual/working-vision prompt-section construction. Text and voice use this service; unrelated transport, mood, policy and channel-specific instructions remain controller-owned.

### Verification

- Focused scoped-memory, prompt, and text/voice preparation tests: 13 files passed, 125 tests passed.
- JavaScript syntax checks passed for the shared service, both turn controllers, cognition and visual-memory services.
- `git diff --check` passed.
- Full backend suite: 117 files passed, 7 failed; 934 tests passed, 13 failed. Failures match the previously recorded unrelated drive-reader/chat fixtures (8), voice-clone timeout (1), Piper environment (1), missing persona fixture (1), auth environment (1), and Guide voice asset (1).

### Deferred

- The canonical snapshot is still descriptive; a single operational turn orchestrator has not been extracted.
- The final model-message arrays still intentionally differ in channel-specific policy, raw-history placement, vision-frame, and mood/delivery context. Shared memory sections are now identical in content and ordering.
- No migration tool or UI for assigning `legacy_unscoped` rows has been added. Rows remain available to management APIs.
- Profile display name versus approved identity-memory precedence is unresolved.
- Retrieval-intent gating and per-turn appraisal caching are not implemented.

## Phase 11B: Shared Memory and Preference Prompt Sections

Status: implemented; complete turn orchestration and full final-message parity remain deferred. Not committed.

### Changes

- Extended `turnMemoryContextService` to build one ordered set of user-memory, saved-visual, working-vision, persona-preference, and user-emotional-profile system messages.
- Text and voice now consume the same generated section messages. Voice previously omitted the persona preference and user emotional-profile sections; those are now included.
- Kept raw-history, attached-frame, mood, policy, interaction-core and delivery instructions channel-specific.
- Added coverage for normalized shared message ordering and voice model-message injection of both preference sections.

### Verification

- Focused prompt/context parity suites: 5 files passed, 59 tests passed.
- JavaScript syntax checks passed for the shared service and both turn controllers.
- `git diff --check` passed.

### Deferred

- Full text/voice final model-message arrays remain different where channel behavior requires it; no claim of byte-for-byte parity is made.
- The shared turn orchestrator is not extracted.
- Identity precedence, legacy-memory reassignment, retrieval-intent gating, and per-turn appraisal caching remain unresolved or unimplemented.

## Phase 11C: Shared Turn-Context Preparation Orchestrator

Status: shared retrieval and memory-context preparation extracted and used by text and voice; full turn execution orchestration remains deferred. Not committed.

### Changes

- Added `prepareSharedTurnContext()` to own the shared turn-context preparation path: scoped persona/user retrieval, relevance-gated raw-history and visual retrieval, dependent working-vision retrieval, shared prompt-section construction, and raw-history prompt formatting.
- Moved the identical personal-query matching rules into the shared service, so text and voice apply the same raw-history gate.
- Moved visual-memory gating and retrieval into that same shared path. Retrieval failures use the common logged degradation behavior; skipped retrieval stages preserve zero-invocation performance metrics.
- Text and voice controllers now consume the same prepared context result. Channel-specific mood, mode/policy, interaction core, attached-frame formatting, transport and delivery remain in their existing owners.
- Added tests for scope propagation, raw/visual gate behavior, dependent working-vision inputs, shared sections, and skipped-stage instrumentation. The existing real-path parity test continues to exercise both channel preparation paths.

### Verification

- Focused orchestration, context-parity, controller and memory regressions: 13 files passed, 127 tests passed.
- JavaScript syntax checks passed for the shared service and both controllers.
- `git diff --check` passed.

### Deferred

- This orchestrates shared context preparation, not a single lifecycle owner for complete turn acceptance, mood, generation, persistence and delivery.
- Final text/voice model-message arrays still differ where channel-specific context requires it.
- The identity and preference boundaries selected by the owner are addressed in Phase 11D below.

## Phase 11D: Identity and Legacy-Preference Boundaries

Status: implemented and verified; awaiting owner review before commit.

### Decisions and Changes

- Turn identity precedence is current-turn explicit correction, then the saved profile display name, then the active scoped learned identity memory. Text and voice use this resolver through shared turn-context preparation.
- An explicit name correction changes only the active turn's resolved identity. The existing user-memory candidate flow may stage it for review; the correction does not update the account profile.
- New interaction-learned persona preferences are scoped to `(personalityId, userId)`. Explicit/manual preferences remain persona-global.
- Scoped preference lookup, duplicate/merge matching, mood reinforcement, decay and pruning now operate within the active user's learned-preference scope. Anonymous turns do not retrieve, reinforce, or create user-learned preferences.
- Existing learned preferences without user provenance retain `legacy_unscoped` and are excluded from conversational retrieval. Existing explicit preferences are classified as persona-global based on their existing source. Management listing can still inspect quarantined rows; no learned preference is reassigned to an invented owner.
- Vision extraction, candidate staging, promotion, approval and expiry remain unchanged in this slice.

### Verification

- Focused identity, preference, context, voice-controller and parity suites: 7 files passed, 46 tests passed.
- `git diff --check` passed.

### Deferred

- No UI or migration workflow for assigning quarantined legacy learned preferences has been added.
- Learning extraction lifecycle parity between text and voice remains a separate slice.
- No complete turn orchestrator or delivery behavior was changed.
- Identity precedence, legacy-memory reassignment, retrieval-intent tuning, and per-turn appraisal caching remain unresolved or unimplemented.