# Phase 9 execution plan

Date: 2026-12-06

Status: Step 9.1 readiness hardening is implemented. Steps 9.2 through 9.6 have not been started. Live apply stays off until the project owner authorizes a specific later step in writing. Rick Sanchez, personality 25, is the named pilot identity for that later step. It is not a code default and it is not set in `backend/.env`.

Audit: `PHASE_9_READINESS_AUDIT.md`.

## Goal

Let one approved personality receive validated memory transitions. Every other personality stays in shadow mode. Influence notes stay independently off. A missing or invalid pilot id applies nothing.

## Dependencies

1. Owner approval of the pilot mechanism in this file. Granted for readiness hardening on 2026-12-06. Not granted for shadow collection or live apply.
2. Owner choice of one numeric `personalityId`. The named identity is Rick Sanchez, 25. Tests may use that id. Production code must keep reading it from the environment.
3. Owner decision on prune. Granted: generic prune must not hard-delete `recent` or `long_term`. It may still delete non-anchor `working` rows. Explicit delete and clear remain the authorized deletion path. The lifecycle manager still does not delete.
4. A shadow sample for that personality, produced with the council flag on and the apply flag off, then read by a person.
5. The new tests in this file, executed and passing.
6. A process restart after any later flag change. The running process does not reload `backend/.env`.

Council of Echoes changes are not a dependency. Do not add council calls to the sidecar.

## 9.1 Pilot isolation

Add two optional environment variables. Leave them commented in `backend/.env.example`. Do not set them in `backend/.env` as part of the implementation.

| Variable | Arms | Legal value |
| --- | --- | --- |
| `VOXIS_MEMORY_PILOT_PERSONALITY_ID` | Memory transitions, and only when `VOXIS_MEMORY_COUNCIL_APPLY` is also on | One canonical positive integer |
| `VOXIS_INFLUENCE_PILOT_PERSONALITY_ID` | Influence activation, and only when `VOXIS_INFLUENCE_APPLY` is also on | One canonical positive integer |

Parsing rules:

- Trim the value.
- Accept only a string that is entirely digits and whose integer value is greater than zero.
- Reject empty, `all`, `*`, decimals, signs, comma lists, and any second id.
- The memory id and the influence id are read separately. Setting one does not authorize the other.
- A newly created personality is outside the pilot until the owner changes the value and restarts.

Fail closed:

- Apply flag off: every personality stays shadow, including the named id.
- Apply flag on and the pilot value missing, invalid, or equal to no loaded personality: every personality stays shadow. Log one `pilot_closed` warning per tick with the reason. Do not apply to a guessed id.
- Apply flag on and the pilot value matches one loaded id: that personality may be applied. Every other personality is still reviewed and stored with `applied = 0` or influence status `shadow`.

Application-time check, in addition to the scheduler:

- `runMemoryReview` calls `applyMemoryDecision` only for the authorized personality, and it passes that personality id into the manager.
- `applyMemoryDecision` requires `options.personalityId` before it loads the row.
- A missing required id rejects with `pilot_not_configured` and does not call `getMemory` or `saveMemory`.
- It then loads the row and compares the memory owner with the required id.
- A mismatched id rejects with `personality_not_authorized` and does not call `saveMemory`.
- Both rejections insert an audit row with `applied = 0`.
- The manager check is the authority. A scheduler filter is not sufficient.

Influence check:

- `runCognitiveReview` may persist status `active` only when the influence apply flag is on and `personalityId` matches the influence pilot id.
- Otherwise it persists status `shadow`, including when the memory pilot matches and the influence pilot does not.
- The moderate cap stays `effectiveWeight <= 0.6`.
- Injection still requires `VOXIS_INFLUENCE_NOTES` and an unexpired `active` note.

Do not replay old `applied = 0` rows. Only a decision produced by a review that passes the gate is applied. Do not add a backfill.

Files to change when this step is authorized:

- `backend/services/dualRegulatorFlags.js`
- `backend/services/dualRegulatorScheduler.js`
- `backend/services/memoryCouncilService.js`
- `backend/services/memoryLifecycleManager.js`
- `backend/services/cognitiveCouncilService.js`
- `backend/.env.example`
- `backend/tests/dualRegulatorPilot.test.js` (new)

Existing lifecycle tests pass `personalityId: 7` into `applyMemoryDecision`. That is the fixture personality those tests already used. Their transition assertions are unchanged.

Side effects to avoid:

- Do not start the timers from the pilot variables alone. `VOXIS_MEMORY_COUNCIL` and `VOXIS_COGNITIVE_COUNCIL` remain the scheduler switches.
- The authorized prune exception is above. Do not change chat extraction, the cognition loop, mood, voice, or the sidecar.
- Do not set any flag in the live environment.

9.1 was implemented on 2026-12-06 under those rules. The files listed above now contain the gate. `backend/tests/memoryLifecycleManager.test.js` passes personality id 7, which is the fixture id those tests already used. `backend/services/dualRegulatorMetrics.js`, `backend/services/dualRegulatorSchema.js`, `backend/services/dualRegulatorStore.js`, `backend/models/memoryModel.js`, and `backend/tests/dualRegulatorSafeguards.test.js` cover the three extra safeguards. The shadow-report script exists for a later human review. It was not run against `backend/voxis.sqlite`.

## 9.2 Shadow log review

Before any apply flag is set:

1. Owner authorizes shadow collection for the councils, still with both apply flags unset.
2. Restart the backend from `backend/` so `VOXIS_MEMORY_COUNCIL=1` and `VOXIS_MEMORY_SHADOW_PERSONALITY_ID=25` are loaded. Leave `VOXIS_MEMORY_COUNCIL_APPLY` and `VOXIS_MEMORY_PILOT_PERSONALITY_ID` unset. A missing shadow id evaluates nobody. The shadow id does not authorize application. Leave `VOXIS_COGNITIVE_SHADOW_PERSONALITY_ID` unset unless a later cognitive review is separately authorized.
3. Wait until at least one completed review exists for the intended personality. Personalities with 12 or more working rows can produce a review on the first open gate. That includes Ara (23), Dark Ara (24), Rick Sanchez (25), and Reginald P (910004) on the 2026-12-06 snapshot.
4. A person reads the report. The report is not an approval by itself.

The read-only reporter now exists at `backend/scripts/dualRegulatorShadowReport.js`. It prints counts and one line per decision: personality id, review status, shadow bit, action, applied bit, rejection reason, target layer, confidence, and error. It omits memory content. It queries SQLite names directly (`memory_id`, `rejection_reason`, `personality_id`, `created_at`). `summarizeRegulation` now normalizes those names as well. Do not treat either helper as approval to apply. The script was checked against an in-memory fixture. It has not been run on the live database, and this step does not authorize that collection.

Join decisions through `memory_council_reviews.personality_id`. Also join `memory_id` to `personality_memory.personalityId` and show both. A mismatch is a defect, not a row to apply.

The 2026-12-06 report is in `PHASE_9_READINESS_AUDIT.md`. It is empty. Empty is not approval to skip the shadow window.

## 9.3 Activation safety

Implement the tests below in `backend/tests/dualRegulatorPilot.test.js` before any live flag is set. Use an in-memory store or a temporary SQLite file. Do not open `backend/voxis.sqlite`.

| # | Case | Expected |
| --- | --- | --- |
| 1 | Apply on, pilot id matches the memory's personality | Layer changes, `applied = 1`, audit row written |
| 2 | Apply on, another personality is reviewed in the same tick | That personality's decision stays `applied = 0` and its layer stays `working` |
| 3 | Apply on, pilot variable missing, blank, `all`, or a list | No personality is applied, including a personality that would otherwise match |
| 4 | Manager is called with a memory whose personality id differs from the authorized id | `personality_not_authorized`, no `saveMemory` |
| 5 | Influence apply on, memory apply on, influence pilot unset | Memory may apply for its pilot, influence status stays `shadow` |
| 6 | Memory council client throws during a chat fact write | The fact write still returns |
| 7 | Both council clients throw during `runCognitionLoopOnce` | The loop still returns and does not call the council runners |
| 8 | The same promote decision is applied twice | One layer transition, second result `invalid_transition`, one row |
| 9 | Apply on for one review, then apply off for the next | The second review stores shadow decisions and does not change the layer again |
| 10 | A shadow decision row exists, then an authorized apply runs | The original decision row is unchanged |

Cases 6 and 7 are already covered in substance by `dualRegulatorPhase8.test.js` and `cognitionLoopService.test.js`. Keep those tests. The new file should still fail the council runners directly so the pilot module cannot create a new dependency from chat or the 15-minute loop.

Also keep the existing lifecycle coverage: expiry, hold exhaustion at 2, allow-decay leaving expiry unchanged, supersession hidden from current retrieval, deleted and expired rows rejected, anchors not demoted by schema default, and sensitive long-term promotion rejected.

`memoryCandidateService.test.js` must keep using a disposable `VOXIS_SQLITE_PATH` and must be launched from `backend/`. Its fixture reset deletes live personality, user, and memory tables when it is pointed at `backend/voxis.sqlite`.

## 9.4 Controlled memory activation

Do not perform this step under this plan's current authorization.

When the owner later authorizes it, the procedure is:

1. Confirm the pilot tests passed on the build that will boot.
2. Confirm a person has read a non-empty shadow report for the named personality.
3. Confirm influence flags are still unset.
4. Confirm `VOXIS_MEMORY_LAYERS` is still unset. Layer filtering changes chat retrieval and the sidecar context block. It is a later decision.
5. Set only these in `backend/.env`: `VOXIS_MEMORY_COUNCIL=1`, `VOXIS_MEMORY_COUNCIL_APPLY=1`, and `VOXIS_MEMORY_PILOT_PERSONALITY_ID` to the approved id.
6. Restart the backend from `backend/`.
7. Confirm the startup log shows memory apply true and the pilot id. Confirm the cognitive apply flag is false.
8. After the first applied tick, run the shadow report. Applied rows must belong to the pilot id. Every other personality must still show `applied = 0`.
9. Compare `personality_memory.layer` counts with the applied promote count. Investigate any non-working row that has no applied decision.
10. Watch the next chat turn and the next cognition run for that personality. Both must finish. Prune may delete non-anchor `working` rows. It must not delete `recent` or `long_term`. Record working deletions separately from council rejects.

There is no historical replay. Rows that were recommended during the shadow window stay `applied = 0` unless a new review emits them again and the manager accepts them.

## 9.5 Influence activation

Separate authorization. Do not combine it with 9.4.

Preconditions: memory pilot has a reviewed sample of applied transitions, the owner names an influence pilot id, and the moderate cap is still 0.6 in code.

Procedure when authorized:

1. Set `VOXIS_COGNITIVE_COUNCIL=1` first, with `VOXIS_INFLUENCE_APPLY` unset, and collect shadow notes.
2. A person reads those notes.
3. Set `VOXIS_INFLUENCE_APPLY=1` and `VOXIS_INFLUENCE_PILOT_PERSONALITY_ID` to the approved id. Leave `VOXIS_INFLUENCE_NOTES` unset until the stored rows have been checked.
4. Restart. Confirm new rows for other personalities stay `shadow`.
5. Only then set `VOXIS_INFLUENCE_NOTES=1` and restart, so prompt injection begins for active unexpired notes.
6. Confirm injected text still says the notes are not goals, facts, or user instructions, and that effective weight is at most 0.6.

The memory apply flag is not an influence authorization.

## 9.6 Expansion criteria

Stay on one personality until all of these are true for a review window the owner accepts:

- Applied decisions exist only for the pilot personality.
- Non-pilot reviews in the same window are shadow.
- `personality_not_authorized` and `pilot_not_configured` rejections, if any, have `applied = 0` and no matching layer write.
- Promotion, hold, allow-decay, and rejection counts in the report match the decision table.
- Hold exhaustion stops at two consecutive holds.
- Expired rows are not promoted.
- A deleted or disabled row is not promoted.
- Chat still completes a normal turn for the pilot personality and for one non-pilot personality.
- The cognition loop still completes on its 15-minute configuration and still does not call either council.
- No active influence note exists unless 9.5 was separately authorized.
- `POST /api/internal/context` and `POST /api/internal/round` are unchanged.
- The owner can name the rollback they would use.

Expansion to a second personality is a new id change, a new restart, and a new review. Creating a personality must not add it.

## Rollback

Future application stops when `VOXIS_MEMORY_COUNCIL_APPLY` is removed, or when the pilot id is removed or made invalid, followed by a backend restart. Do the same independently for `VOXIS_INFLUENCE_APPLY` and `VOXIS_INFLUENCE_NOTES`.

Leave audit rows and already-written layer columns in place. Do not bulk-delete `personality_memory`. Do not drop the governance columns. A later revert of a specific row requires an explicit, logged manager call that the owner authorizes separately. That call does not exist yet, and this plan does not add it in 9.1.

If the pilot boundary itself misbehaves, stop the memory scheduler by unsetting `VOXIS_MEMORY_COUNCIL` and restarting. Chat, voice, mood, and the cognition loop keep their existing paths.

## Acceptance for the implementation step

9.1 met these conditions on 2026-12-06:

- The ten pilot tests pass in `backend/tests/dualRegulatorPilot.test.js`, plus the check that a pilot id alone does not arm the schedulers.
- Safeguard tests cover SQLite field names, `personality_id`, promoted-layer prune protection, and explicit delete and clear.
- The existing dual-regulator, lifecycle, cognition, keyword, retrieval, personality-memory-write, and disposable-database candidate suites still pass.
- `backend/.env` does not contain the dual-regulator flags or either pilot id.
- The diff does not touch Council of Echoes, sidecar route behavior, mood, or voice. The authorized prune change is limited to keeping `recent` and `long_term` out of generic prune.
- `applyMemoryDecision` rejects a foreign personality id with `personality_not_authorized` before `saveMemory`.

9.2 shadow collection and 9.4 live activation are still not authorized.
