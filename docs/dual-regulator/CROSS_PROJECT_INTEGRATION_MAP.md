# Cross-project integration map

Date: 2026-12-06

Status: Boundary map for Phase 9. Voxis readiness hardening is in the Voxis tree and stays default-off. Counsel of Echoes was not modified. This file does not authorize shadow collection or live application. The sidecar contract is unchanged.

Repositories:

- Voxis: `X:\Voxis`
- Counsel of Echoes: `X:\counsel-of-echoes`

The product name in the second repository is Counsel of Echoes. The directory name is `counsel-of-echoes`.

## Responsibilities

| Concern | Owner | Where it lives |
| --- | --- | --- |
| Personality, mood, voice, and chat | Voxis | `backend/server.js`, persona services, frontend |
| Personality memory rows and their lifecycle | Voxis | `personality_memory` in `backend/voxis.sqlite` |
| User memory and user-context models | Voxis | `user_memory`, `persona_preferences`, `user_context_models` |
| Fast cognition loop | Voxis | `cognitionLoopService.js`, 15-minute stored interval |
| Memory Consolidation Council and Cognitive Regulation Council | Voxis | `memoryCouncilService.js`, `cognitiveCouncilService.js`, their schedulers |
| Retention rubric and layer transitions | Voxis | `memoryRubric.js`, `memoryLifecycleManager.js` |
| Chamber deliberation | Counsel of Echoes | `src/core/council.ts` and seat providers |
| Seats that propose and critique | Counsel of Echoes | GPT, Claude, and Ara. `getEnabledAgentIds` returns those three |
| Conversation router and Forge | Counsel of Echoes | `src/conversation/`, `src/forge/` |
| Run transcripts and eval packets | Counsel of Echoes | `data/runs/`, `data/evals/` |

Voxis is not a chamber seat. `src/core/agents.ts` still has a `voxis` profile named The Humanist. `getEnabledAgentIds` ignores the old include flag and returns `gpt`, `claude`, and `grok`. `createProviderForAgent` does not construct a Voxis provider. Seat-contract tests lock that behavior.

The word council means three different things:

1. The Counsel of Echoes chamber.
2. The conversation router that decides whether to offer that chamber.
3. The Voxis CRC and MCC, which review Voxis memory and behavior on their own clocks.

## What crosses the boundary today

Counsel of Echoes calls Voxis only in ollama mode, and only through `src/providers/voxisContext.ts`.

| Call | When | Voxis route | Payload | Failure |
| --- | --- | --- | --- | --- |
| Context fetch | Before proposals, one call per seat | `POST /api/internal/context` | `seatId`, `topic` clipped to 500 characters, `maxChars` clamped 500–800 | Empty context, round continues |
| Round write | After synthesis, not awaited | `POST /api/internal/round` | `topic`, `outcome` clipped to 600 characters, optional mood delta, seat ids | `{ ok: false }`, round already finished |

Defaults: `VOXIS_URL` is `http://127.0.0.1:3101`. `VOXIS_CONTEXT=false` skips both calls. Timeout defaults to 1200 ms, bounded 200–4000. The internal header is `X-Voxis-Internal-Key` when `VOXIS_INTERNAL_SECRET` is set.

Voxis binds seats with `VOXIS_SEAT_GPT`, `VOXIS_SEAT_CLAUDE`, `VOXIS_SEAT_GROK`, or `VOXIS_SEAT_MAP`. An unbound seat returns empty context and writes nothing.

Context assembly is local. `internalContextHandler` loads the bound personality, reads mood, and ranks topic-matching memories. It does not call an LLM. It does not call CRC or MCC.

Round persistence is local. `roundWriteQueue.js` writes one `personality_memory` row of type `council` at importance 6, up to three extra rows of type `note`, and may call `updateMoodState` for a clamped mood delta. The queue is in-process and is discarded if the process stops first. On 2026-12-06 the live table had no `council` rows.

Critique and synthesis do not call Voxis. Proposal prompts receive the context block through `composeSeatPrompt`. The context is one string. CoE does not receive layer ids, review ids, or influence records as structured fields.

## Ownership rules

Voxis owns the personality-memory lifecycle, including rows that the round writer inserted. Counsel of Echoes does not get a client for `applyMemoryDecision`, the audit tables, or the pilot flags.

Counsel of Echoes owns chamber proposals, critiques, synthesis, router decisions, Forge packets, and its own run store. A Voxis influence note is not a seat proposal, a Forge packet, or a conversational recommendation. A memory-lifecycle decision is none of those either.

Sharing a fact does not transfer ownership. A round outcome may be copied into `personality_memory`. After that copy, retention, promotion, prune, and deletion are Voxis decisions. CoE does not update those rows later.

User memory stays on `user_memory`. The chamber does not read or write it through the sidecar contract.

Mood shown to the chamber is a read. The optional round mood delta is an existing Voxis write through `updateMoodState`. CRC is still forbidden to write mood. Phase 9 does not add a second mood writer.

## Phase 9 effects on the contract

No Phase 9 change is required in `X:\counsel-of-echoes`.

These Voxis flags would be visible to CoE only as changes in the context string or in later memory rows:

| Flag | Effect on the sidecar |
| --- | --- |
| `VOXIS_MEMORY_COUNCIL` | None on the request path. A later tick may classify rows that chat or the round writer already stored. |
| `VOXIS_MEMORY_COUNCIL_APPLY` | Changes `layer`, `expiresAt`, and `reviewJson` on accepted rows. Context text changes only if retrieval starts honoring those columns. |
| `VOXIS_MEMORY_LAYERS` | `loadContextCandidateMemories` uses `governRetrievedMemories`. Expired and superseded rows drop out of the context block. |
| `VOXIS_INFLUENCE_NOTES` | Affects the Voxis persona prompt. The sidecar context builder does not append influence notes. |
| Pilot allowlist | Limits which personality's rows can change layer. Seat binding still chooses which personality a seat reads. |

`VOXIS_MEMORY_LAYERS` is the flag that changes the CoE context block. Leave it unset during the first memory-apply pilot.

Candidate selection does not currently exclude memory type `council`. It excludes `council_review`, `influence_note`, reflections, open loops, and reach-out rows. If round writes accumulate and a personality reaches 12 working rows, oldest `council` lines can enter a memory review. That is a Voxis selection rule. The fix, if the owner wants one, belongs in Voxis candidate selection. It is not a reason to edit the CoE client.

## Integration opportunities

These are separate from Phase 9. None of them are approved.

1. Keep the sidecar as context-in and round-out. A later observability export could let CoE show that a seat's context was layer-filtered, without giving CoE write access to layers.
2. If round-written `council` rows should never be promoted, exclude that memory type in `memoryCandidateSelection.js` and cover it with a Voxis test.
3. A shadow-report summary could be attached to a Voxis health or admin surface. It should not be posted back through `/api/internal/round`.
4. Seat bindings and the pilot personality are different choices. A seat can be bound to a personality that is still in shadow. Do not infer the pilot id from `VOXIS_SEAT_*`.

Explicitly out of scope:

- Calling CRC or MCC from `voxisContext.ts`, `conversationComplete.ts`, or `src/conversation/service.ts`.
- Letting Forge or a chamber verdict apply memory transitions.
- Copying `personality_memory` into the CoE run store as a second system of record.
- Treating the Humanist profile as a live fourth seat.

The same boundary is already stated in `X:\counsel-of-echoes\NEXT_STEPS.md` under "Voxis dual-regulator boundary" and in `X:\Voxis\docs\dual-regulator\DESIGN.md` under "Counsel of Echoes".
