# Phase 12 — Conversational Integrity and Memory Lifecycle

Date: 2026-12-08
Status: active implementation. Phase 12 remains incomplete pending integrated acceptance.

## Purpose

Close the remaining conversational architecture gaps before authorizing Dual-Regulator shadow collection. Phase 12 is separate from Dual-Regulator Phase 9. No shadow flags, apply flags, or pilot IDs are changed by this phase.

## Verified baseline

- Phase 11A–11D changes are recorded in `docs/CONVERSATIONAL_ARCHITECTURE_IMPLEMENTATION_LOG.md`. The log records scoped memory contracts, shared prompt sections, shared turn-context preparation, and identity/preference boundaries. Phase 11B–11D are explicitly awaiting review/commit in that log.
- The current branch is `voxis-integration`, synchronized with its upstream before this work. The working tree contains existing unrelated edits plus Phase 12 changes in `backend/models/memoryModel.js`, `backend/services/memoryCandidateService.js`, related tests, and this plan. Existing untracked material includes `backend/services/relationalEngagement.js`, recovery databases, voice assets, media, and personal images. Preserve all of it; do not stage broadly.
- Dark Ara correction 1 is present: `messageMayNeedDrive()` requires explicit current-turn drive/path intent, or an explicit named prior file/folder reference plus an inspection verb. Regression tests cover generic-pronoun false positives.
- Dark Ara correction 2 is present: `shouldEnforceScientistStructure()` no longer uses message length plus a trailing question mark. Explicit analytical cues and casual overrides remain; regression tests exist.
- Dark Ara correction 3 now has layered safeguards: `getRelevantPersonalityMemory()` relevance-gates importance-9+ objective memories at 0.40; unknown-provenance and importance-9+ inferred candidates remain pending even when the review experiment is off; lower-importance inferred candidates may still be learned, but promotion caps them at 8. Candidate provenance is joined back onto retrieved memories and labeled as inferred/unverified in persona and user-context prompt sections. Explicitly sourced memories retain the existing importance range.
- Vision-derived persona memories use candidate staging in `visualMemoryService.js`; the older `createVisionMemoryCandidate({ persist: true })` compatibility helper has no production caller in the current source search (only tests call it directly). Working observations and media already have one-hour expiry, while user-confirmed observations are intentionally non-expiring. An opportunistic cleanup now removes expired working observation rows and safely unlinks expired, unreferenced media during subsequent vision capture.
- Candidate review now has authenticated list/approve/reject endpoints and a Memory Journal review queue. Listing is constrained to the signed-in user's own user-memory candidates and owned personas; a persona view also surfaces user-global and matching persona-scoped user candidates. `legacy_unscoped` candidates are excluded. Approval still uses the existing ownership checks and lifecycle transition guard. A read-only legacy-scope audit endpoint and Memory Journal preview now show owned legacy records, linked provenance where available, and explicit ambiguity labels; there is no reassignment endpoint or automatic migration. Full route integration tests and visual QA remain outstanding.
- Live scope inventory found 295 `personality_memory`, 50 `user_memory`, and 141 `memory_candidates` rows marked `legacy_unscoped`. These are quarantined from the new candidate-review list and must not be silently reassigned. The audit UI is designed to expose evidence and ambiguity without changing any row.
- Shared text/voice turn-context preparation exists. Full end-to-end turn ownership, learning-extraction parity, and a per-turn appraisal cache are not established by the current implementation log.

## Work sequence

### 12.0 — Baseline protection and reproducibility
- Preserve all existing working-tree and untracked artifacts.
- Record branch, exact modified/untracked paths, and current test baseline.
- Run only focused tests against isolated temporary databases. Do not run a full suite until every DB-mutating test is confirmed isolated.
- Do not commit or push until the user explicitly requests it.

### 12.1 — Dark Ara conversational integrity
- Keep the existing drive-intent and Scientist-mode fixes; strengthen tests for the exact Forge-to-unrelated-topic sequence.
- Relevance-gate unresolved schemes/leverage and other active objectives. Importance is not a substitute for relevance.
- Preserve durable identity facts and stable preferences; do not indiscriminately suppress all high-priority memories.
- Distinguish explicit user evidence, verified events, inferred interpretations, and active objectives in candidate metadata and prompt rendering.
- Prevent an assistant's speculative interpretation of the user's motives from being promoted as a verified/high-priority fact without supporting user evidence or review.
- Preserve explicit retrieval when the user asks about the Forge.
- Leave Dark Ara's persona goals, traits, quirks, and existing memories unchanged during code-level isolation tests.

### 12.2 — Legacy-memory quarantine and reassignment
- Keep `legacy_unscoped` rows quarantined from ordinary conversational retrieval.
- Build a read-only inventory and preview tool showing candidate ownership evidence and ambiguity. The authenticated scope-audit endpoint and Memory Journal preview are now implemented; the live inventory currently shows all 486 durable/candidate rows as `legacy_unscoped` (295 personality memories, 50 user memories, 141 candidates).
- Add explicit, auditable per-row reassignment only after a human selects the target scope. No reassignment mutation or UI action is implemented yet.
- Never bulk-assign ownership based on the currently active persona or user.

### 12.3 — Complete-turn ownership contract
- Define one turn lifecycle contract across text and voice: accepted input, resolved identity/context, retrieval, appraisal, generation, memory extraction/staging, persistence, delivery, cancellation, and terminal state.
- Keep channel-specific transport and delivery behavior separate.
- Make shared turn-context preparation an enforced dependency, not merely a descriptive snapshot.
- Preserve idempotency, canonical history, and existing voice delivery accounting.
- Verified implementation: `canonicalTurnModel.js` persists owner-bound `canonical_turns` and ordered `canonical_turn_events`. The text controller creates the accepted record, enriches its snapshot, advances to `generating`, and records `completed`, `aborted`, or `failed` terminal outcomes. Internal text/voice preparation also creates the canonical record; voice delivery persistence advances it on acknowledged completion or terminal delivery status.
- Verified implementation: ordinary text turns persist both user and assistant transcript rows through `createChatMessage()` after a disconnect/abort guard, then embed them asynchronously. Tracked voice continues to use its delivery-aware persistence path, preserving accepted input, acknowledged assistant output, and partial-delivery semantics.
- Verified implementation: text SSE owns an `AbortController`; response disconnect aborts the turn signal, provider generation receives that signal, and controller checks prevent transcript persistence and subsequent memory extraction after cancellation. The canonical ledger records the terminal abort.
- Audit finding: voice has stronger delivery ownership (stable turn ID, owner-bound ledger, idempotent start, segment acknowledgements, partial transcript semantics). However, the delivery snapshot previously dropped `sourceOccurredAt`; this was fixed and regression-tested so voice memory extraction retains the source timestamp after acknowledged delivery.
- Remaining work is integration hardening: exercise the full real controller paths for text and voice, verify every failure/cancellation edge produces one canonical terminal outcome, and reconcile older controller tests with the newer retrieval and abort-signal contracts.

### 12.4 — Vision-memory lifecycle
- Trace every caller of `createVisionMemoryCandidate()`.
- Ensure automatic vision observations pass through the candidate boundary and carry source timestamp, confidence, evidence, scope, and expiry.
- Keep user-confirmed observations distinguishable from inferred observations.
- Remove or constrain direct-write compatibility only after caller and test coverage is complete.
- Do not silently turn temporary working observations into indefinite durable memory.

### 12.5 — Text/voice learning parity
- Compare post-turn extraction, candidate staging, provenance, source modality, source turn ID, and source timestamp in text and voice.
- Route both through shared extraction/staging contracts where behavior should be identical.
- Retain channel-specific transport metadata and delivery semantics.
- Add real-path parity tests, not only mocked snapshot comparisons.

### 12.6 — Retrieval intent and per-turn appraisal efficiency
- Gate expensive memory/visual/history retrieval using current-turn intent and explicit context requirements.
- Verified implementation: `prepareSharedTurnContext()` gates persona/user long-term retrieval with `shouldRetrieveLongTermMemory()`, visual retrieval with `shouldRetrieveVisualMemory()`, working observations with current-turn visual/follow-up intent, and raw-history retrieval with `isPersonalMemoryQuery()`.
- Verified implementation: ambiguous mood adjudication is wrapped by `turnAppraisalCache.js`, scoped to turn ID, user, persona, and appraisal input. Cache hit/miss diagnostics are exposed. The shared `advanceTurnMood()` wrapper now forwards canonical `turnId` and `AbortSignal` into `stepAndPersistTurnMood()` so internal text/voice callers receive the same scoping and cancellation behavior.
- Cache appraisal/retrieval results only within a stable turn ID and scope; never reuse across users, personas, or turns.
- Record cache hit/miss and retrieval invocation metrics.
- Keep fail-open/degrade behavior explicit and observable.

### 12.7 — Phase 12 acceptance
- Focused regression suites pass.
- Text/voice parity tests pass for shared extraction and context contracts.
- Database integrity and scope checks pass using isolated test databases.
- Dark Ara Forge-to-unrelated-topic scenario passes without drive access, forced Scientist formatting, or irrelevant active-scheme injection; explicit Forge questions still retrieve relevant history.
- No persona records or live environment flags are changed during implementation.
- Phase 12 is marked complete only after code, tests, and this log are reconciled.

## Dual-Regulator boundary

Dual-Regulator Phase 9 remains separate. The current Phase 9 execution plan says shadow collection steps 9.2–9.6 have not started and require a separate owner authorization. Phase 12 work does not authorize or enable shadow collection, memory application, or cognitive influence. Rick Sanchez (personality 25) remains a documented future pilot, not an active environment setting.

## Current execution status

| Area | Status |
|---|---|
| Phase 11A–11D | Implemented per log; local review/commit state must be preserved |
| Dark Ara drive routing | Implemented in source; focused regression coverage present |
| Dark Ara Scientist formatting | Implemented in source; focused regression coverage present |
| Dark Ara memory relevance/provenance | Relevance gate, inferred/unknown safeguards, importance cap, and prompt provenance labels implemented and focused-tested; scoped candidate-review API/UI implemented, visual QA and full route integration test remain open |
| Legacy memory reassignment workflow | Read-only audit plus manual per-record reassignment API/UI implemented; persona records can be scoped to the owner's persona context, user records can be assigned globally or to the selected persona, linked promoted-candidate metadata follows atomically, and unpromoted candidates remain quarantined; visual QA and owner review of each row remain open |
| Complete-turn ownership | Core persistence and cancellation paths implemented for text and voice; full controller-level integration and edge-case acceptance remain open |
| Vision lifecycle | Working records expire after one hour; opportunistic expired-row/media cleanup implemented and focused-tested; legacy helper retained for tests |
| Text/voice extraction parity | Shared personality-memory writer is used by both channels; text/voice modality, turn ID, timestamp, scope, and inferred provenance are covered by focused tests; voice delivery now retains sourceOccurredAt; complete-turn lifecycle parity remains open |
| Retrieval intent and per-turn appraisal cache | Long-term, visual, working-vision, and raw-history retrieval are intent-gated; semantic mood appraisal is cached per turn/owner/persona; stage duration/invocation/failure telemetry is covered; no duplicate same-turn retrieval path was found to justify a second result cache |
| Dual-Regulator shadow collection | Not authorized; remain disarmed |

## Latest validation checkpoint — 2026-12-08 (continued)

- Full backend suite: 137 test files passed; 1,053 tests passed, 1 skipped, 0 failed. The earlier intermittent `openVoiceWorker` queued-job ordering assertion did not reproduce. Vitest still emits a `MaxListenersExceededWarning`; it did not fail the run and remains a separate cleanup item.
- Focused canonical turn/appraisal integration suite: 10 files passed, 130/130 tests. Focused legacy-scope/reassignment suite: 2 files passed, 43/43 tests, including endpoint route registration, authorization denial, persona/global scope selection, linked-candidate synchronization, repeat-operation rejection, conflicting-scope rollback, and audit visibility for user memories inside a selected persona view.
- Final backend regression rerun after route registration and ownership hardening: 137 test files passed; 1,054 tests passed, 1 skipped, 0 failed. Frontend production build passed; non-blocking Vite/esbuild, external config-script, and large-chunk warnings remain.
- Test isolation remains limited to `internalChatController.test.js` and `canonicalTurnPreparationParity.test.js`; those suites use unique temporary SQLite databases, drain deferred writes, and close before cleanup. Unrelated tests retain their existing seeded-database behavior.
- Manual legacy-memory reassignment is implemented in `memoryScopeReassignmentService.js`, exposed by `POST /memory-scope-audit/:recordType/:recordId/reassign`, and wired into Memory Journal. Each durable memory row must be explicitly assigned. Personality rows are assigned to the owner's selected persona scope; user rows require an explicit choice between `user_global` and the selected `persona_user` scope. Associated promoted-candidate ledger rows synchronize in the same transaction and an audit record is written. Candidate rows without a promoted durable memory remain quarantined and cannot be reassigned through this endpoint.
- No legacy memories have been reassigned in production. Current quarantine counts remain 295 `personality_memory`, 50 `user_memory`, and 141 `memory_candidates` rows. The `memory_scope_reassignment_audits` table is present and has no entries.
- The three test-generated production canonical-turn rows identified during initial integration testing were deleted with their four dependent event rows after owner authorization. The production database now has 34 canonical turns; memory-table counts are unchanged. SQLite integrity check is `ok`; foreign-key check is empty.
- Frontend production build: passed. Existing Vite/esbuild deprecation, external `/voxis-config.js` bundling, and large-chunk warnings remain non-blocking.
- `git diff --check`: clean. No commit or push performed; pre-existing untracked assets, recovery files, and unrelated modifications remain preserved.
- Remaining Phase 12 work: manual owner review/reassignment of the quarantined records, visual QA and route-level candidate-review integration, retrieval-result caching/metrics review, complete text/voice lifecycle acceptance, and final human-reviewed Phase 12 sign-off.

## Latest validation checkpoint — 2026-12-09

- Tracked voice failure diagnostics now preserve a bounded, stage-labelled terminal reason in the canonical turn ledger. Provider credential patterns are redacted; transcripts and audio are not added to diagnostic details. Regression tests cover an LLM failure and redaction.
- The voice stream's explicit no-content/no-audio error path now returns its failure stage and reason to the tracked delivery controller rather than persisting only a generic `failed` status.
- Live tracked voice acceptance passed for turn `live-call-turn-mxgb46xz-1` (personality 25, owner 8): canonical lifecycle `completed`, delivery lifecycle `completed`, `generationFinished=1`, `acknowledged=1`, and `turnStatus=completed`. Assistant message 1424 was persisted with `deliveryStatus=complete`; the user transcript was message 1423. The frontend only emits segment delivery acknowledgement from the playback adapter after a clip has started and its audio element fires `ended`.
- Database verification after the live test: SQLite `integrity_check=ok`; `foreign_key_check` returned no rows. No changes were made to memory ownership/scope records.
- Focused backend voice acceptance: 3 files passed, 56/56 tests. Frontend live-call adapter: 14/14 tests. Backend regression suite excluding the independently failing `tests/openVoiceWorker.test.js`: 137 files passed, 1,053 tests passed, 1 skipped. That excluded worker file reproduces an unrelated queued-job ordering assertion failure when run by itself (10 pass, 1 fail).
- Frontend production build passed. Existing Vite/esbuild deprecation, external `/voxis-config.js` script, and large-chunk warnings remain non-blocking. `git diff --check` passed.
- Backend process restarted with the diagnostic changes loaded at 9:49 AM Central; frontend and backend health checks returned `ok`.
- Memory review route integration now has an HTTP-level Express test covering authenticated candidate listing, approval, rejection, read-only scope audit, and explicit record reassignment. Unauthenticated access returns 401 before the controller/service layer; controller error statuses are preserved. The focused review/route/reassignment group passed 48/48 tests, and the expanded retrieval/memory metrics group passed 75/75 tests.
- Retrieval metrics acceptance now verifies that active persona, user, visual, raw-history, working-vision, and preference stages each record one invocation, while intent-gated stages report zero duration and zero invocations. The tracker reports hashed turn correlation, channel, duration, invocation count, and failures without logging retrieved content.
- A second retrieval-result cache was deliberately not added: the text and voice controllers each invoke shared context preparation once per canonical turn, and no repeated same-turn retrieval path was found. The existing appraisal cache remains scoped by turn, user, and personality. A result cache without a demonstrated duplicate workload would add stale-read risk without a measured cache-hit benefit.
- Dark Ara continuity regression now runs the Forge-related question before the unrelated dinner follow-up. The high-importance Forge objective is retrieved for the related question, excluded from the unrelated follow-up, and the durable preferred-name anchor remains available in both.
- Rendered browser inspection confirmed the Memory Journal is mounted and populated for Rick (personality 25): 0 pending review candidates; 91 distinct legacy persona memories; 50 legacy user memories; and 72 legacy candidate-ledger records. The displayed row count initially disagreed with the category counts because promoted candidate joins duplicated durable memory rows and the persona query's 100-row limit cut the joined result off.
- Fixed the scope-audit service to aggregate linked candidate provenance before joining, so each durable memory appears exactly once while retaining linked candidate IDs, distinct provenance/modality/evidence/lifecycle summaries, and a linked-candidate count. The Memory Journal now shows the linked-candidate count and explicitly warns that legacy content may be inferred, inaccurate, outdated, or unverified. Reassignment confirmation now requires the owner to independently verify both content accuracy and intended scope.
- Added regression coverage proving duplicate promoted candidates produce one durable-memory audit row for both persona and user memories. Added retrieval regression coverage proving `legacy_unscoped` persona and user memories are excluded from normal retrieval. Focused audit/retrieval/review-route group passed 26/26 tests. Frontend production build passed; existing Vite deprecation, external config-script, and chunk-size warnings remain.
- Production quarantine remains unchanged: 91 legacy persona memories for Rick, 50 legacy user memories, 72 legacy candidates in Rick's audit view; reassignment audit rows remain 0. No records were approved, rejected, or reassigned by this visual QA pass.
- The ordinary Memory Journal facts endpoint was also corrected: `getAllPersonalityMemory` now requires an explicit `userId` and returns only that owner's `persona_user` rows; the authenticated controller passes `req.voxisUser.id`. With no owner scope, the model fails closed to an empty list. Legacy-unscoped rows remain visible only in the separate quarantine audit and are not exposed as ordinary editable facts.
- Added regression coverage at both model/retrieval and controller levels, including denial for an unowned persona. Focused controller/retrieval tests passed 14/14. Latest full backend regression excluding the known standalone OpenVoice worker ordering test: 138 files passed, 1,056 passed, 1 skipped. The `MaxListenersExceededWarning` remains a non-failing test-run warning.
- Remaining Phase 12 gates: refresh the browser and confirm the ordinary facts list excludes the legacy rows while the 213-row quarantine audit remains visible; human review of quarantined legacy records one row at a time (no rows reassigned); live production sampling of turn-performance metrics; and owner sign-off. Dual-Regulator Phase 9 shadow collection and live apply remain disarmed.
