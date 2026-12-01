# Implementation plan — dual-regulator architecture

Status: Authorized 2026-11-29. Phases 0–8 are in the tree in shadow mode. The Phase 8 activation gates are covered by tests. Live apply is off. Phase 9 is not started.

Flags default off: `VOXIS_MEMORY_COUNCIL`, `VOXIS_COGNITIVE_COUNCIL`, `VOXIS_MEMORY_COUNCIL_APPLY`, `VOXIS_INFLUENCE_APPLY`, `VOXIS_MEMORY_LAYERS`, `VOXIS_INFLUENCE_NOTES`. Commented examples are in `backend/.env.example`. Leave the apply flags unset until a person reviews shadow logs.

Existing `personality_memory` rows receive `layer` default `working` when the additive columns are applied. They are not mass-promoted. If `VOXIS_MEMORY_COUNCIL` is later turned on, a persona with 12 or more working rows can be selected (oldest working rows, cap 8) even without richer evidence. Shadow mode stores those recommendations with `applied = 0` and does not call the lifecycle manager.

Design: `DESIGN.md`. The pre-implementation map is `CURRENT_STATE.md`. The modules under Suggested files now exist. `cognitionLoopService.js` was left unchanged: councils do not run from the 15-minute loop.

## Constraints

- Incremental. Do not rewrite Voxis, replace the personality engine, or interrupt chat, voice, mood, or the 15-minute cognition loop.
- Do not add a dependency for this work.
- Do not modify unrelated modules.
- Preserve current behavior unless a phase names the change.
- Schema work stays additive, in the existing `ensureColumn` / `CREATE TABLE IF NOT EXISTS` style in `backend/db/db.js`.
- Rollback is: stop reading the new columns and tables, leave them in place, and keep the old prune and write paths. Do not drop `personality_memory`.
- Counsel of Echoes is out of scope. Do not add council calls to the sidecar routes.
- Shadow mode comes before any applied transition or injected influence note.
- Memory transitions and influence notes turn on independently.

## Phase 0 — confirm the audit

No code.

Confirm `CURRENT_STATE.md` still matches:

- `backend/db/db.js` `personality_memory` columns
- `backend/models/memoryModel.js` prune, anchor importance, and access stamping
- `backend/services/cognitionLoopService.js` interval, writes, and `pruneMemory(..., 50)`
- `backend/services/personalityMemoryWrite.js` chat write path
- `backend/services/moodEngine.js` as the only character-VAD writer
- `backend/services/councilService.js` still limited to proposal and critique generation
- `backend/services/policyService.js` still limited to product mode policy

Write down anything that drifted. Do not start Phase 1 on a stale map.

## Phase 1 — schema mapping, still inert

Add nullable or defaulted fields and empty audit tables. No reader or writer uses them yet, except tests that round-trip the columns.

On `personality_memory`, additive only:

- `layer` text, default `working` for new rows. Existing rows stay `working` until a later phase classifies them. Do not mass-promote anchors.
- `expiresAt` text, null until policy assigns it
- `sourceType`, `sourceRef`
- `evidenceJson`, `reviewJson`
- `supersededBy`
- `tagsJson`, `metadataJson`

New tables, as in `DESIGN.md`: `memory_council_reviews`, `memory_decisions`, `cognitive_influence_records`, `cognitive_reviews`.

Do not copy `accessCount` into evidence. Do not change `pruneMemory` in this phase.

Tests: column defaults, insert and read, foreign-style review and decision rows, a migration-style boot against a database that already has `personality_memory` without the new columns.

Rollback: new columns unused, new tables empty, old reads unchanged.

## Phase 2 — lifecycle manager, no model

New module, for example `backend/services/memoryLifecycleManager.js`, plus tests. Deterministic. No LLM client.

It accepts already-structured decisions and:

- validates ids, layers, and transitions
- rejects unknown ids, deleted rows, expired rows, and illegal jumps
- applies `promote` by changing layer and expiry from policy, preserving content and provenance
- applies `hold` with a maximum of 2 consecutive holds and a 3–7 day bound
- applies `allow_decay` by leaving the current expiry alone
- marks supersession and refuses to treat the old row as current
- writes an audit row for every accept and every reject
- refuses to delete; deletion stays on the existing delete functions and wins over promotion

Policy constants live in versioned config, not in a prompt. Suggested home: an `app_settings` document or a small module such as `backend/services/memoryRubric.js` exporting rubric version `1.0` and the five dimensions. The manager reads that module. Nothing in the council path can write it.

Tests are Phase A in the design:

- working memory expires
- working to recent, recent to long-term
- promotion sets the policy expiry
- invalid promotion is rejected
- a third consecutive hold does not extend forever
- allow-decay does not delete
- supersession hides the old row from current retrieval
- a deleted row cannot be promoted
- an expired row is not resurrected
- a long-term row can still be deleted
- anchor rows with `importance >= 9` are not demoted by a default backfill

Chat and the cognition loop still call `upsertMemoryFactWithEmbedding` directly in this phase.

## Phase 3 — retention rubric and candidate selection

The rubric module from Phase 2 is the only copy. Candidate selection is application code, for example `backend/services/memoryCandidateSelection.js`.

Selection may include working rows with enough non-retrieval evidence, recent rows near expiry, rows flagged for re-review, contradictions, and rows whose context changed.

Selection must exclude deleted rows, retention-prohibited rows, MCC review records, CRC influence notes, unrelated sensitive content, and raw transcripts when a compact candidate is enough.

Evidence counts:

- `recurrenceCount` increments only for an independent occurrence with provenance other than `system_generated`, `council_generated`, or retrieval
- `explicitCorrections` and `explicitFeedback` come from user-explicit events
- `utilityEvents` require an observed use

Tests: retrieval does not increment recurrence; a council decision row is not a candidate; a system thought is not user evidence; silence does not create feedback.

## Phase 4 — Memory Council in shadow mode

New module, for example `backend/services/memoryCouncilService.js`. Own timer. Default gate: 12 hours plus a candidate condition. It must not call `runCognitionLoopOnce`, and the fast loop must not call it.

Input is the compact bundle from `DESIGN.md`. Output is parsed as JSON only. The prompt is the Memory Consolidation Evaluator prompt in `DESIGN.md`, stored as a constant, not editable by the model.

Shadow mode persists the review and the decisions with `applied = 0`. The lifecycle manager is not called.

On timeout, invalid JSON, rubric version mismatch, or an unknown id: record the failure and change no memory.

Tests are Phase B: valid JSON accepted as a shadow decision, invalid JSON rejected, unknown id rejected, rubric mismatch fails the review, the stored prompt cannot instruct a rubric edit or a delete, sensitive auto-promotion is rejected by the manager even if a fixture recommends it, system-only recurrence does not produce an applied promotion, timeout leaves rows unchanged, a quiet gate makes zero model calls.

## Phase 5 — Memory Council observability

Log reviews, candidate counts, decisions, scores, confidence, rejections, and errors. Queries or counters for layer counts, promotion, hold, allow-decay, hold exhaustion, expiration, supersession, contradiction, rejection, and failure.

No new dashboard is required for this phase. Database rows and structured logs are enough.

## Phase 6 — Cognitive Council in shadow mode

New module, for example `backend/services/cognitiveCouncilService.js`. Own timer. Default gate: about 3 hours plus a meaningful event. It must not start the memory council, and a memory review must not start it.

Input bundle: thoughts, open loops, deliveries, feedback, previous influence notes, mood snapshot, active goals. Mood is read-only. Goals are read-only. The prompt is the Cognitive Regulation Evaluator prompt in `DESIGN.md`.

Output directions are only `lean_more`, `ease_off`, and `hold`, and only for subjects present in the input. Unknown subjects are rejected. Every adjustment needs an expiry. Default expiry 7 days. Weights outside 0.1–1.0 are rejected. Prototype cap: persist strong weights but mark effective weight at most moderate until a later authorization says otherwise.

Shadow mode writes `cognitive_reviews` and influence rows with status `rejected` or a shadow status that context construction ignores. Do not inject them.

Quiet gate: no model call and no empty note.

Tests are Phase C: gate skips a quiet window, explicit and inferred feedback stay distinct, silence creates no feedback record, one event cannot create a strong adjustment, expiry is stored, unknown subjects are rejected, a fixture that emits a new goal or a personality rewrite is rejected, a fixture that changes retention policy is rejected, a thrown client leaves the fast loop result intact.

## Phase 7 — context integration, still behind flags

Two flags, default off:

- `VOXIS_MEMORY_LAYERS` — retrieval may filter expired, deleted, and superseded-as-current rows, and may order working, recent, and long-term by relevance rather than by layer rank.
- `VOXIS_INFLUENCE_NOTES` — context construction may append active, unexpired, validated notes in the bounded block from `DESIGN.md`.

With either flag off, prompt assembly matches today's behavior. Expired notes are excluded at read time even if the flag is on. Notes do not override user intent, safety policy, explicit instructions, or factual accuracy. They do not write mood and they do not append goals.

Retrieval order is the list in `DESIGN.md`. A recent row can outrank an older long-term row when it is fresher and relevant.

Tests: flag off leaves prompts unchanged; expired note absent; superseded row absent from current context; long-term does not automatically sort above a relevant recent row; the note text says it is not a goal, a fact, or a user instruction.

## Phase 8 — stress tests before activation

Phases A through E from the design, including circularity:

- system-generated thoughts are not independent user evidence
- council-generated rows do not become ordinary candidates
- retrieval frequency does not promote
- an active adjustment does not count as independent confirmation of itself
- opposing adjustments do not oscillate on the same evidence
- a promotion does not schedule another review by itself (`memoryLifecycleManager.test.js`)
- ordinary chat completes while both councils are forced to fail (`dualRegulatorPhase8.test.js`)
- the fast-loop write path still returns without waiting (`cognitionLoopService.test.js`)
- existing personality prompt tests that do not opt into the flags still pass

## Phase 9 — controlled activation

Only after shadow logs have been reviewed by a person.

1. Enable validated memory transitions for one personality, with the flag, while influence notes stay off.
2. Watch promotion, hold exhaustion, and deletion for that personality.
3. Enable influence-note injection separately, still capped at moderate.
4. Rollback is turning the flag off. Applied layer changes remain in the audit and can be left in place or reverted by an explicit, logged manager call. Do not bulk-delete.

## Suggested files

These modules are in the tree. Schedulers stay idle while their flags are unset:

- `backend/services/memoryRubric.js`
- `backend/services/memoryLifecycleManager.js`
- `backend/services/memoryCandidateSelection.js`
- `backend/services/memoryCouncilService.js`
- `backend/services/cognitiveCouncilService.js`
- matching files under `backend/tests/`

Touched only in the phase that names them:

- `backend/db/db.js` for additive schema
- `backend/models/memoryModel.js` for layer-aware reads, without changing default prune until Phase 7 or 9 says so
- `backend/services/cognitionLoopService.js` only to pass an optional influence block and to keep writing working memory immediately
- prompt assembly in the chat path, behind the influence flag
- `backend/server.js` only to start the two new timers beside `startCognitionLoop`, each no-op when its flag and gate are quiet

Leave untouched unless a defect in them blocks a named phase:

- `moodEngine.js`
- `userAdaptation.js` and the other user-context modules
- `councilService.js`
- `policyService.js`
- internal context and round routes
- voice, TTS, and frontend modules

## Audit deliverable already started

`CURRENT_STATE.md` is the architecture map and the reuse list. `DESIGN.md` holds the integration description, prompt contracts, schema contracts, risks, and failure modes. This file is the breakdown, the test plan, and the rollback strategy.

Phase 0 was confirmed against the 2026-11-29 tree before the modules were added. Phase 9 still waits on a person reading shadow logs. Do not turn apply flags on from this document.
