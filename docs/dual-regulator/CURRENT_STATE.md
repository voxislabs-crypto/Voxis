# Current state — dual-regulator mapping

Date: 2026-11-29

Status: 2026-11-29 snapshot of the tree before the dual-regulator modules. The machinery is now in the tree in shadow mode. Flags default off. This file does not authorize Phase 9 or live apply.

## What already runs

Voxis already has a fast cognitive loop, a personality memory store, mood, goals, and a chat write path. There is no Working / Recent / Long-term layer, no memory-lifecycle council, and no expiring behavioral influence record.

| Proposed piece | What exists today | Where |
| --- | --- | --- |
| Fast cognitive loop, about 15 minutes | `cognitionLoopService.js`, started from `server.js`. Interval comes from `getCognitionLoopConfig()` in `settingsModel.js`. Default 15 minutes, clamped 5–180. One `setTimeout` chain. A run that is already going returns `already_running`. | `backend/services/cognitionLoopService.js`, `backend/models/settingsModel.js` |
| Thought, open loop, and reach-out writes | The loop writes `reflection`, `open_loop`, and `reach_out_candidate` rows through `upsertMemoryFactWithEmbedding`, then calls `pruneMemory(personality.id, 50)`. Delivery writes `reach_out_delivery`. | same service, `persistReflection`, `evaluateDeliveryPolicy` |
| Chat memory writes | After a reply, `writeExtractedPersonalityMemories` extracts facts and upserts them, then prunes to 50. This path does not wait on a reviewer. | `backend/services/personalityMemoryWrite.js` |
| Personality memory table | `personality_memory`: integer `id`, `personalityId`, `memoryType`, `content`, `importance` (default 5), `createdAt`, `updatedAt`, `lastAccessedAt`, `accessCount`, `embedding`, `embeddingModel`, `enabled`. No layer, no `expiresAt`, no review JSON, no provenance class, no `supersededBy`. | `backend/db/db.js`, `backend/models/memoryModel.js` |
| Retention today | `pruneMemory` keeps 50 rows and never deletes `importance >= 9` (anchors). `pruneMemories` ranks by importance times a half-life decay (30 days normal, 300 days at anchor). Retrieval stamps `lastAccessedAt` and `accessCount`. A touch inside 7 days multiplies rank by `RECENCY_LIFT` (1.15). That lift is a retrieval rank, not a promotion. | `memoryModel.js` |
| Goals | `personalities.goals` is a JSON array. The fast loop may append up to `maxNewGoalsPerRun` (default 1) goal candidates. | `db.js`, `cognitionLoopService.js` |
| Mood | `moodEngine.js` is the writer of character VAD. User-signal layers (`userAffectDetector`, `userContextTurn`, `userAdaptation`) add prompt directives and do not write character VAD. | `backend/services/moodEngine.js`, `backend/services/userAdaptation.js` |
| Existing "council" | `councilService.js` builds a persona proposal or critique for an outside question. It is not a scheduler and it does not review memory or behavior over time. | `backend/services/councilService.js` |
| Product policy | `policyService.js` resolves scientist/kids mode, safety tier, and performance tier. It is not a memory-retention rubric. | `backend/services/policyService.js` |
| Sidecar used by Counsel of Echoes | `POST /api/internal/context` and `POST /api/internal/round`. Context is mood plus topic-matching memories. No LLM on the context read. | `backend/controllers/internalContextController.js`, round write queue |
| User stores that stay separate | `user_memory`, `persona_preferences`, `user_context_models`. These are user signals and persona tastes, not the cognitive memory layers in the design. | `db.js` |

Schema changes in this repo are additive: `CREATE TABLE IF NOT EXISTS` and `ensureColumn` inside `backend/db/db.js`. There is no separate migration runner.

## What the design would add

The list below is what the 2026-11-29 snapshot was missing. Those modules now exist behind flags that default off. They write onto `personality_memory` and the new audit tables. They do not create a second memory store. Live apply stays off.

- A storage layer (`working`, `recent`, `long_term`) separate from review state and expiration.
- A deterministic lifecycle manager that is the only writer of layer transitions.
- A versioned retention rubric the model cannot edit.
- Memory Consolidation Council: 12–24 hour, event-gated, structured JSON, shadow mode first.
- Cognitive Regulation Council: about 3 hours, event-gated, expiring influence notes, shadow mode first.
- Provenance classes so system-generated and council-generated text are not treated as user evidence.
- Review, decision, and influence audit tables.

## Reuse rules for a later implementation

- Keep `personality_memory.id` as the memory id. The proposal's `mem-uuid` is a logical id, not a second table.
- Keep chat extraction and the 15-minute loop as the immediate write path. They must not wait for either council.
- Keep `importance >= 9` anchor protection until a reviewed replacement exists. A new expiration column does not silently turn anchors into ordinary rows.
- Keep `accessCount` and `lastAccessedAt` as retrieval statistics. Do not copy them into `evidence.recurrenceCount`.
- Leave `moodEngine.js` as the only writer of character VAD. A cognitive influence note is a temporary prompt weight, not a mood write and not a goal write.
- Leave `userAdaptation.js` in place. Influence notes are an additional bounded block, not a replacement for user-signal directives.
- Leave `councilService.js` as the persona proposal/critique helper. CRC and MCC are new modules with their own schedulers.
- Leave `policyService.js` as product mode policy. The retention rubric is its own versioned config.
- Leave `user_memory`, `persona_preferences`, and `user_context_models` on their own tables.
- Counsel of Echoes does not gain a client for these councils. The sidecar contract stays context-in, round-out.
