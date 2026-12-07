# Phase 9 change manifest

Date: 2026-12-06

Live apply remains off. Readiness hardening and the fail-closed shadow evaluation scope are in the Voxis tree. Shadow collection and activation are not done.

## Completed

Documentation from the audit, then the 9.1 hardening authorized on 2026-12-06.

| File | Purpose | Depends on | Verification |
| --- | --- | --- | --- |
| `docs/dual-regulator/PHASE_9_READINESS_AUDIT.md` | Pre-hardening inspection, plus the hardening status recorded after the code landed | Source inspection and a read-only database snapshot | Updated after tests |
| `docs/dual-regulator/PHASE_9_EXECUTION_PLAN.md` | Sequence, pilot design, tests, activation procedure, rollback | The audit | 9.1 implemented. 9.2–9.6 not started |
| `docs/dual-regulator/CROSS_PROJECT_INTEGRATION_MAP.md` | Voxis and Counsel of Echoes ownership and the sidecar contract | Both trees, read-only | Status updated. CoE unchanged |
| `docs/dual-regulator/PHASE_9_CHANGE_MANIFEST.md` | This list | The three documents above | Updated after tests |
| `backend/services/dualRegulatorFlags.js` | Parse one memory pilot id and one influence pilot id. Invalid values fail closed | Single-id rule | Pilot tests 3 and 5 |
| `backend/services/dualRegulatorScheduler.js` | Pass apply only for the loaded pilot personality. Warn once on `pilot_closed` | Flag parser | Pilot tests 1, 2, 3, and 9 |
| `backend/services/memoryCouncilService.js` | Re-check the gate and pass the authorized id into the manager | Scheduler gate | Pilot tests 1, 2, 8, and 10 |
| `backend/services/memoryLifecycleManager.js` | Reject a missing or mismatched personality id before `saveMemory` | Council caller | Pilot tests 1, 4, and 8 |
| `backend/services/cognitiveCouncilService.js` | Keep influence status `shadow` unless the influence pilot matches. Preserve the 0.6 cap | Separate influence flag and id | Pilot test 5 |
| `backend/services/dualRegulatorMetrics.js` | Normalize `memory_id`, `rejection_reason`, and `personality_id` | SQLite store | Safeguard test |
| `backend/services/dualRegulatorSchema.js` | Add nullable `memory_decisions.personality_id` for new and existing databases | Decision audit | Schema test |
| `backend/services/dualRegulatorStore.js` | Write `personality_id` on SQLite decision inserts | Schema | Schema and safeguard tests |
| `backend/models/memoryModel.js` | Keep `recent` and `long_term` out of generic prune. Explicit delete and clear still remove them | Owner prune decision | Safeguard, keyword, and retrieval tests |
| `backend/.env.example` | Commented pilot variables. Personality 25 is the documented later identity, not a live setting | Flag parser | Inspection |
| `backend/tests/dualRegulatorPilot.test.js` | The ten plan cases, plus the scheduler-arming check | The modules above | 11 tests passed |
| `backend/tests/dualRegulatorSafeguards.test.js` | SQLite metrics, decision personality, prune protection, explicit deletion | Metrics, schema, prune | 4 tests passed |
| `backend/tests/dualRegulatorSchema.test.js` | Round trip and migration of a pre-column decision table | Schema | 3 tests passed |
| `backend/tests/memoryLifecycleManager.test.js` | Existing transitions pass personality id 7. A later test records council volume fallback | Manager | 11 tests passed |
| `backend/scripts/dualRegulatorShadowReport.js` | Read-only human report. Omits memory content | Audit tables | Fixture test, then one readonly run on the live database. No rows. |

`IMPLEMENTATION_PLAN.md`, `CURRENT_STATE.md`, and `DESIGN.md` were not edited. `CURRENT_STATE.md` remains the 2026-11-29 pre-build map.

`X:\counsel-of-echoes` was not modified.

Shadow evaluation scope, added after the hardening baseline:

| File | Purpose |
| --- | --- |
| `backend/services/dualRegulatorFlags.js` | Parse `VOXIS_MEMORY_SHADOW_PERSONALITY_ID` and `VOXIS_COGNITIVE_SHADOW_PERSONALITY_ID`. Neither grants apply. |
| `backend/services/dualRegulatorScheduler.js` | A missing, invalid, or unknown shadow id evaluates nobody. A valid id evaluates only that personality. |
| `backend/.env.example` | Commented examples. Personality 25 is the documented memory identity, not a live setting. |
| `backend/tests/dualRegulatorPilot.test.js` | Scope fail-closed, no apply authority, cognitive scope stays independent. |
| `backend/tests/memoryLifecycleManager.test.js` | Records that plain memory type `council` can enter only through the volume fallback. |

## Not started

These still need a separate authorization:

- Step 9.2 shadow collection. When authorized, set `VOXIS_MEMORY_COUNCIL=1` and `VOXIS_MEMORY_SHADOW_PERSONALITY_ID=25` together. Do not set either until the owner asks.
- Step 9.4 memory activation. Do not set `VOXIS_MEMORY_COUNCIL_APPLY` or `VOXIS_MEMORY_PILOT_PERSONALITY_ID` in `backend/.env`.
- Step 9.5 influence activation, including `VOXIS_INFLUENCE_NOTES`.
- Replaying existing `applied = 0` recommendations. No such rows exist in the live database.
- Enabling `VOXIS_MEMORY_LAYERS`.

Optional, still unapproved:

| File | Purpose |
| --- | --- |
| `backend/services/memoryCandidateSelection.js` | Exclude memory type `council` if the owner wants round-written lines kept out of promotion review |
| `backend/tests/memoryCandidateService.test.js` | Refuse to reset tables when `VOXIS_SQLITE_PATH` is unset or points at the live `voxis.sqlite` |

## Explicitly not changed

- `backend/.env` and every live apply flag. All nine dual-regulator names were absent after the hardening run.
- Chat extraction, the cognition loop call graph, mood, voice, TTS, and frontend modules.
- `POST /api/internal/context` and `POST /api/internal/round`.
- `moodEngine.js`, `councilService.js`, and `policyService.js`.
- The Counsel of Echoes repository.
- `personality_memory` row counts. The additive `personality_id` column was applied to the existing empty `memory_decisions` table when a test imported `db.js`.

`dualRegulatorPhase8.test.js` still calls the real candidate stager. The hardening regression added one `memory_candidates` row for target personality 7, status `compatibility_failed`, at `2026-12-07T01:40:03.731Z`. It did not write `personality_memory`. The row was left in place.

## Test evidence for this manifest

Executed 2026-12-06 after the hardening edits.

From `X:\Voxis`:

`npx vitest run tests/dualRegulatorPilot.test.js tests/dualRegulatorSafeguards.test.js tests/dualRegulatorSchema.test.js tests/dualRegulatorCouncils.test.js tests/dualRegulatorPhase8.test.js tests/memoryLifecycleManager.test.js tests/cognitionLoopService.test.js tests/memoryKeywordIndex.test.js tests/memoryRetrieval.test.js tests/personalityMemoryWrite.test.js`

10 files passed, 61 tests passed.

| File | Tests |
| --- | --- |
| `dualRegulatorPilot.test.js` | 11 |
| `dualRegulatorSafeguards.test.js` | 4 |
| `dualRegulatorSchema.test.js` | 3 |
| `dualRegulatorCouncils.test.js` | 8 |
| `dualRegulatorPhase8.test.js` | 1 |
| `memoryLifecycleManager.test.js` | 10 |
| `cognitionLoopService.test.js` | 11 |
| `memoryKeywordIndex.test.js` | 4 |
| `memoryRetrieval.test.js` | 7 |
| `personalityMemoryWrite.test.js` | 2 |

From `X:\Voxis\backend`, with `VOXIS_SQLITE_PATH` pointed at a temporary database that was deleted after the run:

`npx vitest run tests/memoryCandidateService.test.js`

1 file passed, 27 tests passed.

The pre-hardening audit run remains historical: 5 files and 32 tests, then the same 27 candidate tests on a disposable database. Those numbers are not the hardening result.

Shadow-scope review, same day, from `X:\Voxis`:

`npx vitest run tests/dualRegulatorPilot.test.js tests/memoryLifecycleManager.test.js tests/dualRegulatorCouncils.test.js tests/dualRegulatorPhase8.test.js tests/dualRegulatorSafeguards.test.js tests/dualRegulatorSchema.test.js tests/cognitionLoopService.test.js tests/webSearchService.test.js tests/driveChatService.test.js tests/interactionCapabilityService.test.js`

10 files passed, 71 tests passed. Pilot 16. Lifecycle 11. The live shadow report was then run read-only and printed no reviews and no decisions. `backend/voxis.sqlite` stayed 12591104 bytes. Personality memory stayed 267 working rows. The `compatibility_failed` candidate `2203e51e-fb3d-4c0e-bf17-8b47e10d282c` was not modified.
