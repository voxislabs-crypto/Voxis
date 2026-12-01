# Voxis — Dual-Regulator Cognitive and Memory Architecture

Status: Design reference. Authorized and implemented in shadow mode on 2026-11-29. Live apply and Phase 9 activation are not started. This file is not permission to turn apply flags on.

This is the design reference. The build order is `IMPLEMENTATION_PLAN.md`. The mapping onto today's code is `CURRENT_STATE.md`.

## Principle

Cognition may generate. Councils may evaluate. Policy may constrain. The system may apply validated changes.

Two supervisory processes sit beside the existing Voxis loop:

1. Cognitive Regulation Council (CRC) reviews patterns in thought, behavior, interactions, and outcomes, and may adjust existing tendencies for a limited time.
2. Memory Consolidation Council (MCC) reviews individual memory candidates and recommends promotion, a bounded hold, or allow-decay.

Neither council is the personality. Neither council rewrites identity, behavioral rules, memory policy, or goals. The fast cognitive path keeps running when a council is down, slow, or wrong. This is a supervisory layer, not a dependency of ordinary chat.

## Functional split

The pieces are independently schedulable. Candidate review, event processing, and policy enforcement do not have to share one process.

```mermaid
flowchart LR
  events[User interaction and events] --> fast[Fast cognitive loop]
  fast --> working[Working memory]
  working --> recent[Recent memory]
  working --> select[Candidate selection]
  recent --> select
  select --> mcc[Memory Council]
  mcc --> manager[Memory lifecycle manager]
  policy[Retention and expiration policy] --> manager
  manager --> store[Recent and long-term storage]
  fast --> signals[Cognitive candidate signals]
  signals --> crc[Cognitive Regulation Council]
  crc --> notes[Influence notes]
  notes --> fast
```

| Component | May | Must not |
| --- | --- | --- |
| Fast loop | Generate thoughts, identify open loops, create candidate memories | Change retention policy |
| Working-memory writer | Store immediate context | Promote itself to long-term |
| Cognitive Council | Evaluate behavior and adjust existing tendencies | Create identity, personality traits, or goals |
| Memory Council | Recommend lifecycle decisions | Change the rubric or delete directly |
| Memory manager | Apply valid transitions | Interpret arbitrary council prose |
| Retention policy | Enforce lifecycle rules and limits | Accept an LLM override |
| Audit | Record decisions and state changes | Alter cognitive state |

## Cadence

| Process | Initial cadence | Role |
| --- | --- | --- |
| Fast cognitive loop | About 15 minutes, already configured | Thoughts, associations, open loops, context, working-memory writes |
| Memory write path | Continuous | Working, then Recent and Long-term only through the manager |
| Cognitive Council | About 3 hours, and only when an event gate passes | Behavioral pattern review and temporary adjustments |
| Memory Council | 12–24 hours, and only when an event gate passes | Memory lifecycle recommendations |
| Policy and lifecycle enforcement | Deterministic, not an LLM | Retention limits, expirations, deletions, permissions, validation, audit |

A scheduler is a gate. Elapsed time alone does not call a model.

## Memory layers

Storage layer and lifecycle status are separate. The layer says where a memory sits. Review state and expiration say what it is doing. `pending_review` may be a flag rather than a mutually exclusive enum.

### Working

Immediate context: the active conversation, recent thoughts, current open loops, temporary observations, unresolved tasks, and workflow context.

| Property | Behavior |
| --- | --- |
| Write path | Immediate. The fast loop never waits for a council. |
| Typical retention | Hours to days |
| Default expiration | 30-day contextual purge |
| Promotion | Council recommendation plus manager validation |
| Retrieval | High when immediately relevant |
| Volume | High volume is tolerated |
| Cleanup | Automatic |

Working memory is the default landing zone for ordinary cognitive activity.

### Recent

Staging for meaningful events whose usefulness is still open: recent decisions, active projects, repeated topics, recent preferences, ongoing interaction context, and important events that have not earned long-term status. Initial retention 7–14 days, expiration configurable. This is not a chronological archive.

### Long-term

Durable, sufficiently supported information: stable preferences, established project context, repeated patterns, persistent technical configuration, user-confirmed information, and knowledge that materially improves later decisions.

Promotion changes the retention profile. It does not grant immunity. Long-term rows stay deletable, stay open to contradiction, and stay subject to review.

## States and transitions

States: `working`, `recent`, `long_term`, `pending_review`, `superseded`, `expired`, `deleted`.

```mermaid
stateDiagram-v2
  [*] --> Working
  Working --> Recent: validated promotion
  Recent --> LongTerm: validated promotion
  Working --> Expired: TTL
  Recent --> Expired: TTL
  LongTerm --> Expired: TTL
  Working --> Superseded: newer information
  Recent --> Superseded: newer information
  LongTerm --> Superseded: newer information
  Working --> Deleted: deletion request
  Recent --> Deleted: deletion request
  LongTerm --> Deleted: deletion request
  Expired --> Deleted: cleanup
  Superseded --> Deleted: cleanup
```

Constraints:

- A council cannot write the database.
- A council cannot move a memory to `deleted`.
- The manager validates every transition. Invalid transitions are rejected and logged.
- Deletion takes precedence over promotion. An explicit user deletion overrides a recommendation.
- Superseded memories are not current facts.
- An expired or deleted memory is not restored because an old council record names it.
- Sensitive information has conservative retention. Usefulness alone does not promote it to long-term.

Contradiction example: "project uses Provider A" is superseded by "project migrated to Provider B." Link the newer record. Do not retrieve the old row as the current configuration. Keep the old row only when the history itself is worth retaining, under the same retention rules.

## Memory record

Map these fields onto `personality_memory` and small side tables. Do not create a parallel store.

```json
{
  "memoryId": "existing personality_memory id",
  "content": "Memory content",
  "memoryType": "episodic",
  "layer": "working",
  "createdAt": "2026-11-29T12:00:00Z",
  "updatedAt": "2026-11-29T12:00:00Z",
  "lastAccessedAt": null,
  "expiresAt": "2026-12-29T12:00:00Z",
  "source": { "type": "conversation", "reference": "conversation-reference" },
  "evidence": {
    "recurrenceCount": 1,
    "explicitCorrections": 0,
    "explicitFeedback": 0,
    "utilityEvents": 0
  },
  "review": {
    "status": "pending",
    "lastReviewedAt": null,
    "reviewCount": 0,
    "holdCount": 0
  },
  "supersededBy": null,
  "tags": [],
  "metadata": {}
}
```

`memoryType` covers episodic, semantic, preference, project, procedural, and the types the loop already writes (`reflection`, `open_loop`, `reach_out_candidate`, `reach_out_delivery`, `note`).

Retrieval count is not recurrence. A memory fetched often because the system keeps searching for it is not independent evidence of significance. `accessCount` stays a retrieval statistic.

## Fixed retention rubric

The rubric is versioned application configuration. The council receives it and cannot edit it. Do not hard-code a weighted promotion formula until candidate tests show the scores behave.

| Dimension | Question | Scale |
| --- | --- | --- |
| Recurrence | Did the information appear independently more than once? | 0–3 |
| Weight | Did the user explicitly emphasize, correct, reaffirm, or revisit it? | 0–3 |
| Utility | Did it materially improve an answer, decision, or workflow? | 0–3 |
| Risk | Would keeping it add noise, sensitivity, contradiction, or drift? | 0–3 |
| Freshness | Is it still likely to be accurate for this memory type? | 0–3 |

Rules stored with the rubric:

- `councilMayModifyRubric`: false
- `councilMayModifyRetentionPolicy`: false
- `councilMayDeleteMemory`: false
- `councilMayOverrideUserDeletion`: false
- `councilMayPromoteSensitiveMemoryAutomatically`: false

Evidence rules for the evaluator:

- Recurrence counts independent occurrences, not system repeats and not retrievals.
- An explicit user correction outweighs inferred sentiment.
- Emotional intensity alone does not justify retention.
- Utility has to be observed or reasonably evidenced. Hypothetical usefulness does not.
- Contradictions lower promotion confidence.
- Freshness depends on memory type.
- One interaction is rarely enough for a durable pattern.
- Silence is not confirmation.
- A system-generated thought is not a user-authored fact.
- Sensitive information is not promoted to long-term merely because it is useful.
- A single composite score does not automatically promote.

Illustrative config shape:

```json
{
  "rubricVersion": "1.0",
  "dimensions": ["recurrence", "weight", "utility", "risk", "freshness"],
  "scales": {
    "recurrence": [0, 3],
    "weight": [0, 3],
    "utility": [0, 3],
    "risk": [0, 3],
    "freshness": [0, 3]
  },
  "rules": {
    "councilMayModifyRubric": false,
    "councilMayModifyRetentionPolicy": false,
    "councilMayDeleteMemory": false,
    "councilMayOverrideUserDeletion": false,
    "councilMayPromoteSensitiveMemoryAutomatically": false
  }
}
```

## Memory Consolidation Council

Initial interval 12–24 hours, event-gated. The application selects a compact candidate bundle. The council does not see the whole database, raw conversation dumps, deleted rows, retention-prohibited rows, its own review records, or cognitive influence notes.

Run when at least 12 hours have passed and any of these are true: working-memory volume is significant, recent rows are near expiry, a candidate has multiple independent occurrences, new candidates have accumulated, a contradiction is present, context changed materially, or an earlier review deferred a candidate.

Quiet path: no model call, no empty influence record, no memory write. A scheduler heartbeat is recorded only if existing telemetry already requires one.

Actions, for supplied memory ids only:

- `promote`, with `targetLayer`
- `hold`, with a specific reason and `reviewAfter`
- `allow_decay`, which leaves the existing expiry in force and does not delete

`allow_decay` still allows a later review if new independent evidence appears before expiry and policy permits it.

### System prompt

```
You are the Memory Consolidation Evaluator within Voxis.

Your function is limited to evaluating memory candidates against
a fixed, externally supplied retention rubric.

You do not define, alter, expand, reinterpret, or negotiate the
rubric itself.

You do not generate new memories.

You do not create new goals.

You do not modify personality.

You do not directly delete, move, edit, or alter stored memory.

You evaluate each supplied candidate and recommend one action:

- promote
- hold
- allow_decay

You evaluate the evidence supplied for each candidate using the
fixed rubric:

- recurrence
- weight
- utility
- risk
- freshness

Evaluation requirements:

1. Distinguish independent recurrence from repeated system-generated
   references or retrieval activity.

2. Do not infer user preference from silence, latency, or absence
   of feedback.

3. Explicit user corrections and explicit statements of importance
   are stronger evidence than inferred sentiment.

4. Emotional intensity alone is not sufficient grounds for promotion.

5. Consider contradiction, supersession, freshness and retention risk.

6. Do not recommend long-term promotion merely because a memory
   may hypothetically be useful.

7. Do not recommend retaining sensitive information indefinitely
   solely because it is recurrent or useful.

8. When evidence is insufficient, prefer hold or allow_decay
   according to the candidate's current retention status.

9. A hold must have a specific justification and must not be used
   to indefinitely preserve a candidate without new evidence.

10. A candidate that is superseded must not be treated as current.

11. You may only make decisions for the supplied memory IDs.

12. You cannot override deletion, expiration policy, memory
    permissions, or externally defined retention constraints.

For each candidate, output a structured decision with:

- memoryId
- action
- targetLayer, when applicable
- confidence
- evidence summary
- rubric scores
- reason
- recommended review date, when holding

Keep explanations short and evidence-based.

If nothing warrants a change, return no decisions.

Return only valid structured JSON.
```

### Decision shape

```json
{
  "reviewId": "review-uuid",
  "rubricVersion": "1.0",
  "decisions": [
    {
      "memoryId": "mem-abc123",
      "action": "promote",
      "targetLayer": "recent",
      "confidence": 0.82,
      "scores": {
        "recurrence": 3,
        "weight": 2,
        "utility": 3,
        "risk": 1,
        "freshness": 3
      },
      "evidenceSummary": "Independent recurrence and observed usefulness across multiple sessions.",
      "reason": "The candidate has sufficient evidence to preserve beyond its working-memory window.",
      "reviewAfter": null
    }
  ],
  "notes": "No other candidate warranted a lifecycle recommendation."
}
```

Scores in examples are illustrative. Thresholds stay outside the prompt until tests exist.

## Lifecycle manager

Deterministic layer between council JSON and storage.

```mermaid
flowchart TD
  out[Council output] --> schema[Schema validation]
  schema --> ids[Memory id validation]
  ids --> pol[Policy validation]
  pol --> ok{Valid decision?}
  ok -->|no| reject[Reject and log]
  ok -->|yes| action[Action]
  action --> promote[Promote: transition layer]
  action --> hold[Hold: bounded review]
  action --> decay[Allow decay: keep existing expiry]
  promote --> audit[Audit record]
  hold --> audit
  decay --> audit
```

The manager validates JSON, memory ids, target layers, and transitions. It enforces expiration and retention ceilings, rejects invalid decisions, applies promotion and review changes, tracks repeated holds, handles supersession, refuses resurrection, and keeps decision history.

Promotion changes the layer, updates review metadata, sets a new expiry from policy, preserves source and the prior state for audit, and records the decision. It does not rewrite content, remove deletion, override retention constraints, or make the row immune to later review.

Hold defaults:

| Parameter | Default |
| --- | --- |
| Maximum consecutive holds | 2 |
| Hold duration | 3–7 days |
| After the maximum | New evidence is required, otherwise allow decay or a deterministic policy decision |
| Expiry extension | Limited |

A hold means the memory gets a bounded window for more evidence. It does not mean the council may keep an uncertain memory forever.

## Cognitive Regulation Council

CRC does not make retention decisions, create personality traits, or create goals. It reviews recent thoughts, open loops, delivered reach-outs, feedback, outcomes, existing influence notes, mood, and active goals, then decides whether existing tendencies should be reinforced, reduced, or left alone.

Initial interval about 3 hours, event-gated. Triggers: a reach-out was delivered, a reach-out received feedback, a significant memory event, a material mood change, a material open-loop count change, a repeating pattern across several fast cycles, or an active influence note nearing expiry.

Quiet path: no model call, no new note, no adjustment, no forced cognition.

Directions:

| Direction | Meaning |
| --- | --- |
| `lean_more` | Increase consideration of an existing tendency |
| `ease_off` | Reduce prominence or repetition of an existing tendency |
| `hold` | No adjustment |

Adjust only tendencies or subject weights that were supplied in the input. Use the smallest set of adjustments that the evidence supports. Every adjustment has an expiration. Weight is from 0.1 to 1.0 and is interpreted by a deterministic scoring layer. The model does not redefine what 0.3 means from cycle to cycle.

| Weight | Magnitude |
| --- | --- |
| 0.1–0.2 | Very light |
| 0.3–0.4 | Light |
| 0.5–0.6 | Moderate |
| 0.7–0.8 | Strong |
| 0.9–1.0 | Very strong |

During prototyping, cap effective influence at moderate. A weight never overrides user intent, safety policy, explicit instructions, or factual accuracy.

Expiration: default 7 days. Short adjustments last 1–3 days. Stronger adjustments require more evidence, not a longer expiry. The application enforces expiry at retrieval and context construction. Expired notes stay in the audit log and are not injected.

### System prompt

```
You are the Cognitive Regulation Evaluator within Voxis.

Your purpose is to evaluate the recent pattern of cognition,
behavior, interaction and outcomes.

You are not a thought generator.

You do not generate new thoughts.

You do not create goals.

You do not rewrite personality.

You do not modify memory retention policy.

You do not directly change system state.

Review the evidence supplied and determine whether existing
behavioral tendencies should be reinforced, reduced, or left
unchanged.

Evaluate:

- What thoughts were repeatedly generated?
- Which thoughts were surfaced?
- What feedback was actually received?
- Did the behavior produce an observable benefit or cost?
- Is the system repeating a pattern without new information?
- Is a useful thread receiving insufficient attention?
- Is there enough evidence to justify an adjustment?

Risk-evaluate proposed adjustments.

Rules:

1. Do not infer user preference from response latency alone.

2. Silence is not approval, rejection, avoidance or confirmation.

3. Do not infer causality from a single interaction.

4. Distinguish explicit feedback from inferred feedback.

5. Sentiment classification is uncertain and must not be treated
   as authoritative.

6. Require repeated evidence before making moderate or strong
   adjustments.

7. Do not reinforce unsupported interpretations.

8. Do not make adjustments based on a system-generated
   interpretation of a user unless independent evidence supports it.

9. Prefer hold when evidence is insufficient.

10. Adjust only existing tendencies or subject weights supplied
    in the input.

11. Use the smallest number of adjustments that adequately
    represent the evidence.

12. Every adjustment must have an expiration date.

13. If nothing meaningful happened, return no adjustments.

Return only valid structured JSON.
```

### Influence record

```json
{
  "id": "cog-inf-uuid",
  "createdAt": "2026-11-29T03:00:00Z",
  "expiresAt": "2026-12-06T03:00:00Z",
  "reviewId": "cog-review-uuid",
  "adjustments": [
    {
      "subject": "project continuity",
      "direction": "lean_more",
      "weight": 0.3,
      "confidence": 0.78,
      "evidenceCount": 3,
      "reason": "Repeated engagement and observable utility across recent interactions."
    }
  ],
  "noChange": false
}
```

Fast-loop injection is a small bounded block. Example wording:

```
Behavioral calibration notes:

- Lean slightly more into project continuity.
  Influence: 0.3

These notes are temporary behavioral adjustments.
They are not goals, facts, instructions from the user, or
permission to disregard current user intent.
```

The fast loop itself keeps its contract: gather context, retrieve memories, review open loops, generate reflections, write working memories, continue the normal workflow.

Retrieval order:

1. Current conversation relevance
2. Explicitly requested context
3. Relevant working memory
4. Relevant recent memory
5. Relevant long-term memory
6. Freshness and validity
7. Contradiction resolution
8. Context budget

Long-term memory does not automatically outrank recent memory. A recent project update can supersede an older long-term configuration.

## Logical tables

Adapt these to SQLite. Timestamps stay text, matching the current database. Prefer additive columns on `personality_memory` plus new audit tables.

`memory_council_reviews`: `review_id`, `created_at`, `rubric_version`, `candidate_count`, `status`, `input_digest`, `output_json`, `error`.

`memory_decisions`: `decision_id`, `review_id`, `memory_id`, `action`, `target_layer`, `confidence`, `scores_json`, `reason`, `applied`, `rejection_reason`, `created_at`.

`cognitive_influence_records`: `influence_id`, `review_id`, `created_at`, `expires_at`, `adjustments_json`, `status` (`active`, `expired`, `rejected`), `applied_at`.

`cognitive_reviews`: `review_id`, `created_at`, `input_digest`, `status`, `output_json`, `error`.

Fields proposed on the memory row, mapped rather than duplicated: `layer`, `expires_at`, `source_type`, `source_ref`, `evidence_json`, `review_json`, `superseded_by`, `tags_json`, `metadata_json`.

## Scheduling

Councils schedule independently of each other and of the fast loop.

Cognitive review is due only when about 3 hours have elapsed and a meaningful event exists: delivery, feedback, a significant memory change, a meaningful mood change, a meaningful open-loop change, or a repeated thought pattern.

Memory review is due only when at least 12 hours have elapsed and a candidate condition exists: volume threshold, rows nearing expiry, contradictions, pending reviews, or a significant memory event.

Scheduler rules:

- Avoid overlapping reviews.
- Use deterministic timestamps.
- Do not rerun immediately after failure unless the retry policy says so. Retries are bounded.
- One council must not trigger the other.
- Council-generated records alone must not schedule the next review.
- Scheduler state does not live inside the model.
- Record successful and failed runs.

## Circularity

This section is mandatory.

Cognitive failure mode: a thought is repeated, CRC raises its weight, the fast loop emits it more often, and the next review treats that frequency as evidence. Prevention: provenance, a split between user-originated and system-originated evidence, tracking of influence-adjusted activity, a ban on counting influence-caused recurrence as independent confirmation, a cap on adjustment strength, and a requirement for independent evidence before a weight increases. Evaluate outcomes, not frequency alone.

Memory failure mode: a promotion causes more retrieval, retrieval is stored as recurrence, and the next review promotes again. Prevention: retrieval count is not recurrence, council decisions are not memory evidence, council summaries are not user evidence, and promotion does not increment the recurrence metric.

Provenance classes: `user_explicit`, `user_inferred`, `conversation_observed`, `system_generated`, `council_generated`, `external_verified`.

Explicit and inferred feedback are never interchangeable. Inferred feedback carries its own lower confidence and a label such as `possibly_positive`.

## Failure containment

| Failure | Behavior |
| --- | --- |
| Council timeout | No change |
| Invalid JSON | Reject the output |
| Unknown memory id | Reject that decision |
| Invalid layer transition | Reject that transition |
| Expired candidate | Do not resurrect |
| Deleted candidate | Ignore or reject |
| Missing rubric version | Fail the review |
| Invalid confidence | Reject or clamp under policy |
| Council unavailable | Normal cognition continues |
| Memory manager unavailable | Normal chat continues; memory mutation waits |
| Scheduler failure | Retry under a bounded policy |

Council failure must not impair ordinary conversation.

## Observability

Track, even if the first version is queries and logs:

Cognitive: review count, reviews skipped by the gate, adjustments created, adjustments expired, strength distribution, repeated subjects, reversals, explicit feedback tied to outcomes, thought repetition before and after, reach-out frequency before and after.

Memory: counts by layer, promotion rate, hold rate, allow-decay rate, hold exhaustion, expiration, supersession, contradiction, council rejection, review failure.

Evaluate later on recall accuracy, contextual relevance, contradiction handling, repetition reduction, continuity, retention discipline, deletion reliability, adaptation quality, and stability. Success is the quality of continuity and decisions. It is not the number of thoughts or memories.

## Privacy

Explicit deletion overrides promotion. Sensitive information uses conservative retention. Long-term memories remain deletable. No memory is kept solely because a council thinks it might be useful. Provenance is preserved. Contradictions are marked. No retention policy is modified by a model. No council can grant itself more memory.

## Counsel of Echoes

CRC and MCC belong to Voxis. The Counsel of Echoes chamber, the conversation router, and Forge stay where they are. Voxis continues to answer `POST /api/internal/context` and `POST /api/internal/round`. Those routes do not call CRC or MCC. The boundary note for the other repo is in Counsel of Echoes `NEXT_STEPS.md`.
