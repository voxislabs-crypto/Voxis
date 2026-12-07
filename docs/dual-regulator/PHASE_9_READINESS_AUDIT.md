# Phase 9 readiness audit

Date: 2026-12-06

Status: Audit record of the tree before readiness hardening. Hardening landed later the same day. Live application is still off. No production flag was changed. No Council of Echoes code was changed.

Verdict at audit time: Phase 9 was not ready for controlled activation. The dual-regulator machinery was present and the existing shadow-mode tests passed. The live database had never stored a council review. The apply switch could not isolate one personality.

Verdict after readiness hardening: fail-closed single-personality isolation is in code for memory and influence, with independent pilot ids and an ownership check in the lifecycle manager. `summarizeRegulation` reads SQLite column names. `memory_decisions.personality_id` is present. Generic prune no longer hard-deletes `recent` or `long_term` rows. Activation and shadow collection remain unauthorized. Rick Sanchez, personality 25, is the named pilot identity for a later step. It is not a code default and it is not set in `backend/.env`.

## Hardening completed after this audit

The sections below are the inspection record. They describe the defects that hardening then closed. They are not a description of the tree after the code change.

Implemented, still default-off:

- `VOXIS_MEMORY_PILOT_PERSONALITY_ID` and `VOXIS_INFLUENCE_PILOT_PERSONALITY_ID` parse one canonical positive integer. Empty, `all`, `*`, decimals, signs, comma lists, zero, and leading zeros fail closed.
- A scheduler tick with apply on and a missing, invalid, or unknown pilot id warns once with `pilot_closed` and applies to nobody. The pilot variables do not start the timers.
- `runMemoryReview` recomputes authorization, so a stale `apply: true` does not write when the flag or pilot is off. Historical `applied = 0` rows are not replayed.
- `applyMemoryDecision` requires `options.personalityId`. A missing id records `pilot_not_configured`. An owner mismatch records `personality_not_authorized`. Neither calls `saveMemory`.
- Influence status stays `shadow` unless the influence apply flag and the influence pilot id both match. The 0.6 cap is unchanged. `VOXIS_INFLUENCE_NOTES` still gates injection.
- Decision rows store `personalityId`. The SQLite column is nullable `personality_id`. Existing databases gain it through `ensureColumn` on the next `db.js` open. No backfill was required: the live decision table was empty.
- `summarizeRegulation` normalizes `memory_id`, `rejection_reason`, and `personality_id`.
- `pruneMemory` and `pruneMemories` skip `recent` and `long_term`. Explicit `deleteMemoryFact` and `clearPersonalityMemory` still remove every layer. The lifecycle manager still does not delete. This prune protection is active without a flag.
- `backend/scripts/dualRegulatorShadowReport.js` can print a read-only count report. It was not run against the live database. Shadow collection was not started.
- `backend/.env` still has none of the dual-regulator flags, pilot ids, or shadow-scope ids. `VOXIS_MEMORY_LAYERS` stays unset.
- `VOXIS_MEMORY_PILOT_PERSONALITY_ID` restricts live application only. Before the shadow-scope change, a council tick reviewed every due personality. `VOXIS_MEMORY_SHADOW_PERSONALITY_ID` and `VOXIS_COGNITIVE_SHADOW_PERSONALITY_ID` now fail closed: a missing, invalid, or unknown id evaluates nobody, and a valid id evaluates only that personality. Neither id grants application authority. Both remain unset.

The live `personality_memory` table was not rewritten. After the regression run it still held 267 working rows: personality 23 has 83, 24 has 42, 25 has 90, 910004 has 51, and 910433 has 1.

Running `dualRegulatorPhase8.test.js` against the live database calls the real `stageMemoryCandidate`. This regression run added one `memory_candidates` row for target personality 7 with status `compatibility_failed` at `2026-12-07T01:40:03.731Z`. It did not insert a `personality_memory` row. That row was left in place.

Test evidence for the hardening is in `PHASE_9_CHANGE_MANIFEST.md`.

## What this audit checked

Claims in `IMPLEMENTATION_PLAN.md`, `CURRENT_STATE.md`, and `DESIGN.md` were checked against the current source. The live database was opened read-only at `backend/voxis.sqlite`. `backend/.env` was checked for the dual-regulator flag names only.

The historical `CURRENT_STATE.md` still describes the 2026-11-29 tree before these modules existed. The modules it said were missing are now in the tree. That file remains the pre-build map. The body of this audit is the pre-hardening map. The hardening section above is the current readiness state.

## Verified Voxis path

`server.js` starts the 15-minute cognition loop and then calls `startDualRegulatorSchedulers()`. The cognition loop does not import either council. `cognitionLoopService.js` still calls `pruneMemory(personality.id, 50)` after its working-memory writes. Stored cognition config is enabled, interval 15 minutes, maximum 8 personalities per run.

The regulator schedulers stay idle unless their own flags are set. `backend/.env` does not contain any of these names:

| Flag | Effect when set | Present in `backend/.env` |
| --- | --- | --- |
| `VOXIS_MEMORY_COUNCIL` | Starts the memory-council timer | Absent |
| `VOXIS_COGNITIVE_COUNCIL` | Starts the cognitive-council timer | Absent |
| `VOXIS_MEMORY_COUNCIL_APPLY` | Applies memory decisions | Absent |
| `VOXIS_INFLUENCE_APPLY` | Stores influence notes as `active` | Absent |
| `VOXIS_INFLUENCE_NOTES` | Injects active notes into the persona prompt | Absent |
| `VOXIS_MEMORY_LAYERS` | Filters and reorders retrieval by layer, expiry, and supersession | Absent |
| `VOXIS_EXPERIMENT_MEMORY_REVIEW` | Stages chat facts for review before durable write | Absent |

Commented examples live in `backend/.env.example`. Flags are read from `process.env` by `dualRegulatorFlags.js`. Accepted true values are `1`, `true`, `on`, and `yes`. Anything else, including an empty string, is off.

Each armed scheduler polls every 60 minutes. A poll is not a model call. Memory review still requires 12 hours since the last non-skipped review and at least one candidate. Cognitive review still requires about 3 hours and a meaningful signal. A tick already in progress returns `already_running`. A missing LLM configuration returns `llm_not_configured` and does not call the model. A thrown tick is caught and logged. It does not stop the process.

### Memory tick

1. `runMemoryCouncilTick` loads every row from `getAllPersonalities()` with no owner filter.
2. For each personality it loads that personality's `personality_memory` rows, selects at most 8 candidates, and checks the 12-hour gate.
3. `runMemoryReview` sends the fixed Memory Consolidation Evaluator prompt and the compact bundle.
4. The parser accepts JSON only, requires rubric version `1.0`, and drops ids that were not in the candidate bundle.
5. When `apply` is false, each accepted decision is inserted with `applied = 0` and the lifecycle manager is not called.
6. When `apply` is true, each accepted decision is passed to `applyMemoryDecision`.
7. Invalid JSON, a rubric mismatch, a timeout, or an LLM failure inserts a failed review and leaves memory rows unchanged.

`apply` is `isMemoryCouncilApplyEnabled()`. It is one process-wide value. The same boolean is passed for every personality in the loop.

### What the lifecycle manager writes

`applyMemoryDecision` is the only production caller that changes layer, expiry, and review state from a council decision. It is called from `memoryCouncilService.js` only.

It can:

- Promote `working` to `recent` (14-day policy expiry) and `recent` to `long_term` (180-day policy expiry).
- Hold a row at most twice, for 3 to 7 days.
- Record `allow_decay` without changing the existing expiry.
- Reject unknown ids, deleted rows, expired rows, illegal jumps, sensitive long-term promotion, system-only recurrence, and a third hold.
- Insert one `memory_decisions` row for every accept and every reject.

It does not delete. `saveMemory` updates the governance columns, content, importance, and `enabled` on the existing `personality_memory` row. Promotion keeps the prior content and importance.

`sweepExpirations` and `supersedeMemory` exist and are covered by tests. No scheduler calls them.

### Retrieval and influence

`governRetrievedMemories` in `dualRegulatorRetrieval.js` runs only when `VOXIS_MEMORY_LAYERS` is on. With the flag off, chat retrieval and the sidecar context read keep the previous behavior. With the flag on, expired, superseded, and deleted-status rows drop out of current retrieval. A retrieval failure logs a warning and returns the original list.

`resolveInfluenceSection` runs only when `VOXIS_INFLUENCE_NOTES` is on. Injectable notes must have status `active` and an expiry in the future. Shadow notes use status `shadow` and are ignored. Prompt text says the notes are temporary behavioral adjustments and are not goals, facts, or user instructions. Parsed weights are stored, and `effectiveWeight` is capped at `0.6` (`MODERATE_WEIGHT_CAP`) before persistence.

Influence application uses `VOXIS_INFLUENCE_APPLY`, which is independent of `VOXIS_MEMORY_COUNCIL_APPLY`. Both flags are global.

### Schema

`applyDualRegulatorSchema` is additive and runs from `backend/db/db.js` during boot. The live `personality_memory` table has `layer`, `expiresAt`, `sourceType`, `sourceRef`, `evidenceJson`, `reviewJson`, `supersededBy`, `tagsJson`, and `metadataJson`. Audit tables `memory_council_reviews`, `memory_decisions`, `cognitive_influence_records`, and `cognitive_reviews` exist.

Every live memory row is `layer = working`. None are `recent` or `long_term`.

`memory_decisions` has no `personality_id` column. `prior_json` does not include `personalityId`. Ownership of a decision is recoverable only by joining `memory_id` to a row that still exists.

## Live database snapshot

Read-only snapshot after the test runs below. Council audit tables were also empty on the earlier read in this same audit. No memory content was exported.

| Personality id | Name | Owner id | Working rows |
| --- | --- | --- | --- |
| 23 | Ara | 2 | 83 |
| 24 | Dark Ara | 2 | 42 |
| 25 | Rick Sanchez | 2 | 90 |
| 910001 | Test Persona 910001 | none | 0 |
| 910002 | Test Persona 910002 | none | 0 |
| 910003 | Test Persona 910003 | none | 0 |
| 910004 | Reginald P | 2 | 51 |
| 910210 | Mood Isolation Persona | none | 0 |
| 910410 | User Context Persona | none | 0 |
| 910420 | Context Turn Persona | none | 0 |
| 910431 | Mood Source Persona | 2 | 0 |
| 910432 | Voxis Guide | -1 | 0 |
| 910433 | Zoe | 2 | 1 |
| 910434 | Metaphysical Inquiry Engine | 2 | 0 |

`getAllPersonalities()` returns this full list. A later personality insert becomes part of the next tick with no further configuration.

Rows above the volume threshold of 12 working memories: Ara, Dark Ara, Rick Sanchez, and Reginald P. With `VOXIS_MEMORY_COUNCIL` on, each of those four can be sent to the model as the oldest 8 working rows even when those rows have no richer evidence. The implementation plan already states that rule. It is confirmed in `selectMemoryCandidates`.

Council audit counts:

| Table | Rows |
| --- | --- |
| `memory_council_reviews` | 0 |
| `memory_decisions` | 0 |
| `cognitive_influence_records` | 0 |
| `cognitive_reviews` | 0 |

`personality_memory` has no rows of type `council`, `council_review`, or `influence_note`.

`memory_candidates` is a different table. It belongs to the chat fact-staging path, not to the Memory Consolidation Council. The later read counted 43 rows: 36 personality `compatibility_bypassed`, 6 user `compatibility_bypassed`, and 1 personality `compatibility_failed`. An earlier read in this audit counted 42. The candidate test suite used a temporary database. The extra live row was not investigated. Those rows are not council recommendations and they are not approval to apply layer transitions.

## Shadow log review

There is nothing to approve.

A person can rerun this read-only summary. It does not print memory content.

```sql
SELECT personality_id, status, shadow, COUNT(*) AS reviews
FROM memory_council_reviews
GROUP BY personality_id, status, shadow;

SELECT r.personality_id, d.action, d.applied, COALESCE(d.rejection_reason, '') AS rejection_reason, COUNT(*) AS decisions
FROM memory_decisions d
LEFT JOIN memory_council_reviews r ON r.review_id = d.review_id
GROUP BY r.personality_id, d.action, d.applied, d.rejection_reason;

SELECT personality_id, status, COUNT(*) AS influences
FROM cognitive_influence_records
GROUP BY personality_id, status;

SELECT personality_id, status, error, COUNT(*) AS reviews
FROM cognitive_reviews
GROUP BY personality_id, status, error;
```

Result on 2026-12-06: every one of those queries returns no groups. Promotion, hold, allow-decay, rejection, invalid output, timeout, and failure counts are all zero.

`summarizeRegulation` is not a safe report for the live store. The in-memory test store uses `memoryId` and `rejectionReason`. The SQLite store returns `memory_id` and `rejection_reason` unchanged. Scoped decision counts and rejection counts from that helper would be wrong against `voxis.sqlite`.

This review does not approve any recommendation. There are no recommendations.

## Pilot isolation

The current architecture cannot safely activate one personality.

| Question | Verified answer |
| --- | --- |
| Does the scheduler support personality-specific activation? | No. It iterates every personality. |
| Is the apply flag global or scoped? | Global. `VOXIS_MEMORY_COUNCIL_APPLY` is one environment variable. |
| Does the memory council enforce personality ownership at apply time? | No. It limits the model to candidate ids, then calls the manager with the memory id and no personality id. |
| Does the lifecycle manager validate the personality on the memory? | No. `getMemory` loads by primary key. `applyMemoryDecision` has no personality argument. |
| Does influence application have the same gap? | Yes. `VOXIS_INFLUENCE_APPLY` is global. The note is stored with the loop's `personalityId`, and there is no allowlist. |
| Can everyone else stay in shadow mode? | Only by leaving the apply flag off for the whole process. |

Candidate selection is personality-scoped, and the parser rejects an id that was not in that bundle. That stops the model from naming some other row during a normal review. It does not satisfy application-time ownership. Any caller of `applyMemoryDecision` can name any memory id. A missing or invalid pilot id cannot fail closed, because no pilot id exists. Setting the apply flag applies to Ara, Dark Ara, Rick Sanchez, Reginald P, the test personas, and every personality created later.

Filtering the scheduler alone would leave `applyMemoryDecision` unchecked. The execution plan therefore puts the ownership check inside the manager and a separate allowlist check on influence persistence.

## Other application boundaries

These writers change `personality_memory` and are outside the council:

| Writer | What it changes |
| --- | --- |
| `upsertMemoryFact` / chat staging | Inserts a new working row. Default `layer` comes from the column default. |
| `memoryCandidateService.legacyPromote` | Inserts or updates importance and `enabled`. It does not set a council layer. |
| `upsertVisionObservation` | Inserts `layer = 'working'` and `sourceType = 'vision'`. |
| `roundWriteQueue` | Inserts type `council` and optional type `note`, then may update mood. |
| `pruneMemory` | Hard-deletes non-anchor rows outside the top 50 by importance. Layer is ignored. |
| `updateMemoryFact` | Updates content, type, importance, and `enabled`. |
| `dualRegulatorStore.deleteMemory` | Hard-deletes one row and its keyword index. The lifecycle manager does not call it. |

`pruneMemory` remains the chat and cognition cleanup. A promoted row with importance below 9 can be deleted by the next prune once that personality has more than 50 non-anchor rows. Ara, Dark Ara, Rick Sanchez, and Reginald P are already in that range, or cross it on the next write. Promotion does not grant prune immunity. The design says deletion wins and the existing prune stays until a reviewed replacement. That interaction has to be an explicit owner decision before activation.

The chat candidate service is a separate durable-write gate. Its "promotion" means inserting a fact, not moving `working` to `recent`. `VOXIS_EXPERIMENT_MEMORY_REVIEW` is off, so current chat extraction uses the compatibility bypass and then prunes. Phase 9 must leave that path in place.

Mood writes stay in `moodEngine.js` and the existing round-queue `updateMoodState` call. The cognitive council does not write mood, goals, or personality fields. Its parser rejects those keys.

## Safety that already holds

- Council failure records a failed review and does not mutate the memory row. Phase 8 covers a chat write completing while both councils throw.
- The cognition loop test covers a run that writes working memory and does not call either council.
- Repeated promotion to a layer the row has already left is rejected as `invalid_transition`. There is no idempotency key, so a repeated `allow_decay` or a still-legal `hold` inserts another decision.
- Audit inserts are append-only. Application code has no `UPDATE` or `DELETE` for `memory_decisions`.
- Rollback of future application is unsetting the apply flag and restarting the process. `dotenv` loads `backend/.env` at process start. Applied layer changes would remain. There is no bulk revert, and this audit did not add one.
- The moderate influence ceiling is already enforced at parse time.
- Sidecar routes do not call either council.

## Blockers before any live apply

1. No personality allowlist, and no fail-closed behavior for a missing pilot id.
2. No ownership check inside `applyMemoryDecision`.
3. Influence apply is global in the same way.
4. No shadow history exists for a person to review.
5. The live metrics helper misreads SQLite decision columns.
6. The owner has not named the pilot personality.
7. The owner has not decided whether prune may delete a promoted non-anchor row.
8. `VOXIS_MEMORY_LAYERS` is a separate behavior change. Turning it on also changes the memory list behind `POST /api/internal/context`.

## Tests executed

Command, from `X:\Voxis`, on 2026-12-06:

`npx vitest run tests/dualRegulatorCouncils.test.js tests/dualRegulatorPhase8.test.js tests/dualRegulatorSchema.test.js tests/memoryLifecycleManager.test.js tests/cognitionLoopService.test.js`

Result: 5 files passed, 32 tests passed.

| File | Tests | Result |
| --- | --- | --- |
| `backend/tests/dualRegulatorSchema.test.js` | 2 | passed |
| `backend/tests/memoryLifecycleManager.test.js` | 10 | passed |
| `backend/tests/cognitionLoopService.test.js` | 11 | passed |
| `backend/tests/dualRegulatorPhase8.test.js` | 1 | passed |
| `backend/tests/dualRegulatorCouncils.test.js` | 8 | passed |

`memoryCandidateService.test.js` deletes `personality_memory`, `user_memory`, `personalities`, and `users` through the shared `db.js` connection. It was not run against `backend/voxis.sqlite`.

Isolated command, from `X:\Voxis\backend`, with `VOXIS_SQLITE_PATH` set to a temporary file that was deleted afterward:

`npx vitest run tests/memoryCandidateService.test.js`

Result: 1 file passed, 27 tests passed.

An earlier run from `X:\Voxis` failed 2 of those 27. The concurrency children import `./db/db.js` from the process working directory, so they must be launched from `backend/`. That failure is a harness constraint. It is not a Phase 9 behavior failure. The suite passes from `backend/` on a disposable database.

The ten pilot tests named in the assignment do not exist yet. They are specified in `PHASE_9_EXECUTION_PLAN.md`. They were not claimed as passed.

## Recommendation

Implement the pilot boundary in `PHASE_9_EXECUTION_PLAN.md` only after the owner approves that design and names one personality id. Collect shadow reviews with `VOXIS_MEMORY_COUNCIL_APPLY` left unset. Review those rows with the SQL in this document. Do not enable apply, influence injection, or layer-aware retrieval in the same step.
