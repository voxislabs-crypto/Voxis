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