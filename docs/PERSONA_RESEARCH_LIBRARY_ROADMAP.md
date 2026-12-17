# Persona Research Library + Counsel of Echoes Delegation

**Status:** Planned; queued behind Persona V2 and the AI Guide.
**Owner boundary:** Voxis owns durable persona knowledge; Counsel of Echoes (CoE) performs bounded research deliberation; Forge applies code changes only under separate authorization.
**Planning authority:** This document expands the roadmap item in `NEXT_STEPS.md`. It does not authorize implementation, schema migration, production ingestion, or runtime activation.

## 1. Objective

Give each authorized Voxis persona access to a persistent, source-attributed research corpus that can be searched and retrieved through a dedicated research-RAG path alongside ordinary persona memory.

The initial use case is a comparative theology and esoteric-research persona covering Christianity, Gnosticism, and occult traditions. The architecture must be reusable by other personas without sharing their private corpora or confusing research evidence with autobiographical/personality memory.

The system must preserve the distinction between:
- **Source material:** documents and their original bibliographic/source metadata.
- **Extracted content:** normalized text and passage-level chunks.
- **Research notes:** curated annotations tied to specific sources/passages.
- **Interpretations:** claims made by a persona or research seat.
- **Hypotheses and synthesis:** provisional conclusions derived from multiple sources.
- **Persona memory:** selectively retained, separately governed knowledge—not a copy of the research corpus.

## 2. Placement in the Voxis trajectory

This is a committed roadmap item, not the next task to begin immediately.

1. Finish Persona V2 and complete AI Guide integration/acceptance.
2. Preserve the existing Phase 12 conversational-integrity acceptance gate and its documented completion criteria.
3. Complete separately authorized Dual-Regulator shadow collection/review when Phase 12 permits it; keep live apply independently gated.
4. **Then begin the Persona Research Library project**, starting with the architecture audit in this plan.
5. Resume the Mirror research program according to its own resource and evidence gates.

The research-library architecture audit may be reconsidered after V2/AI Guide acceptance, but implementation should not displace the Phase 12 and Dual-Regulator authorization boundaries. The precise ordering of later research-library implementation slices versus Mirror Phase 1 is an owner decision after the audit; this plan does not silently reorder existing gates.

## 3. Architectural boundaries

### Voxis owns
- Persona-scoped repository records and access control.
- Document ingestion, extraction, chunking, embedding, indexing, and deletion/retention policy.
- Research retrieval and injection into authorized chat and voice context.
- Provenance, revision history, and audit records.
- Human-governed decisions to retain research notes or promote selected findings into persona memory.

### Counsel of Echoes owns
- Per-run source gathering and bounded deliberation through its existing three-seat chamber and research adapters.
- Competing interpretations, critique, uncertainty analysis, and synthesis.
- Returning a structured evidence/research packet to Voxis.

CoE must not write directly to Voxis' durable research repository or become another persona-memory store. Voxis remains the authority for what is retained.

### Forge owns
- Applying approved code changes only after a separate, explicit implementation authorization.
- A CoE verdict, research packet, or proposed design is not authorization to change code.

## 4. Work packages and deliverables

### R0 — Architecture audit (first deliverable)
Inspect the actual current implementation before designing new storage:
- SQLite schema and existing persona/user ownership constraints.
- Embedding provider, model identity, dimensions, configuration, and failure behavior.
- Existing research-service and source-ingestion call paths.
- Memory retrieval, ranking, deduplication, and context-budget handling.
- Chat and voice context assembly, including shared services and channel-specific constraints.
- CoE three-seat chamber, research adapters, request/response contracts, and timeout/error behavior.

**Deliverable:** an architecture audit and interface proposal identifying reusable components, missing capabilities, data ownership, migration implications, and unresolved decisions. No schema changes in this work package.

### R1 — Repository and ingestion contract
Design a dedicated persona-scoped research-document model. At minimum, specify:
- Stable document ID and persona/owner scope.
- Canonical source URL or source identifier, title, author/publisher where known, publication date where known, acquisition timestamp, and source type.
- Content hash, revision/version identity, ingestion status, extraction metadata, and deletion/retention state.
- Chunk IDs, passage offsets/page/section references, and links back to the source document.
- Embedding model/version and indexing status.

Keep source documents, extracted chunks, notes, interpretations, and hypotheses as distinct record types or clearly separated entities. Do not store full research documents in `personality_memory`.

Define duplicate detection, re-ingestion, source revision, extraction failure, partial ingestion, and deletion behavior before implementation.

### R2 — Research retrieval contract
Specify a dedicated retrieval path that can return bounded passages alongside ordinary persona memory without conflating their semantics.

Each returned passage must carry provenance sufficient to identify:
- Source document and canonical source reference.
- Title/author/publisher when available.
- Passage location (page, section, paragraph, or character offsets).
- Acquisition/revision information.
- Retrieval score and its interpretation.
- Any extraction or source-quality limitations.

Retrieval must enforce persona/owner isolation, apply configurable relevance thresholds, respect context budgets, support contradictory sources, and degrade gracefully when embeddings or the index are unavailable. Research evidence must be visibly distinguishable from remembered persona facts in the prompt/context contract.

### R3 — Counsel of Echoes research packet
Define a bounded CoE request/response interface using the existing chamber and research adapters.

The request should specify the research question, authorized persona/corpus scope, source-gathering limits, time/token budget, and required output structure. The response should distinguish:
- Sources consulted and passage references.
- Claims attributed to each seat.
- Agreements and disagreements.
- Evidence quality and missing evidence.
- Interpretations versus factual source statements.
- Hypotheses, confidence/uncertainty, and follow-up questions.

CoE returns recommendations and evidence packets; Voxis validates, stores, and decides whether any content is eligible for retention. CoE failure must not block ordinary chat or voice.

### R4 — Human-governed retention
Implement no automatic promotion of CoE conclusions into durable persona memory.

Provide explicit lifecycle states for research artifacts (for example: draft, reviewed, accepted, superseded, rejected, archived) and preserve who/what produced each artifact and when. Retained notes must point back to source passages. Any conversion into persona memory must use the existing governed memory-candidate/review path or a separately approved equivalent—not a direct write from CoE.

### R5 — Chat and voice integration
Expose the same authorized research corpus and retrieval semantics to standard chat and live voice through shared context preparation where practical.

Keep transport and delivery differences channel-specific. Bound retrieved passages, preserve citations/source labels in the model context, and ensure a failed or slow research service degrades to ordinary persona behavior without hanging the turn.

### R6 — Verification and acceptance
Test at minimum:
- Persona and owner isolation, including attempts to retrieve another persona's corpus.
- Source and passage traceability from response context back to stored records.
- Retrieval relevance, ranking, context-budget enforcement, and duplicate suppression.
- Conflicting/contradictory sources and explicit uncertainty.
- Re-ingestion, revised sources, stale chunks, partial extraction, and deletion/retention.
- Chat/voice retrieval parity for equivalent authorized inputs.
- CoE timeout, provider failure, malformed packet, and partial-seat failure.
- No automatic durable-memory promotion and no direct CoE repository writes.
- Regression protection for existing persona memory, canonical turn, and Phase 12 contracts.

Acceptance requires isolated test data, auditable provenance, and owner review. No live corpus migration or production ingestion should be bundled into initial code rollout.

## 5. Non-goals and safeguards

- Do not replace or overload `personality_memory` with document storage.
- Do not merge research claims with verified facts or autobiographical memory.
- Do not let CoE directly mutate Voxis' durable repository.
- Do not let one persona retrieve another persona's private research corpus without explicit authorization.
- Do not treat model-generated synthesis as source evidence.
- Do not automatically promote research conclusions into persona memory.
- Do not make research retrieval a hard dependency for ordinary chat or voice.
- Do not change the existing CoE/Voxis orchestration boundary or introduce bidirectional orchestration.
- Do not implement Mirror, computational-affect adaptation, or Dual-Regulator activation as part of this project.

## 6. Decisions intentionally left open until R0

The architecture audit must resolve these with evidence rather than assumptions:
- Whether source binaries are stored in Voxis or referenced through managed external storage.
- Supported source formats and extraction tooling.
- Whether the existing embedding model/index can support research chunk retrieval or needs a separate index.
- Whether research retrieval shares ranking infrastructure with memory or uses a distinct ranker.
- Corpus-level permissions, sharing, export, and deletion semantics.
- Citation rendering contract for chat and voice.
- CoE packet size, timeout, retry, and partial-result policy.
- Whether the first release supports web sources only or also user-provided files.

## 7. First execution checkpoint

After Persona V2 and AI Guide acceptance, begin R0 only. Return:
1. Current-state component map.
2. Existing schema and service reuse matrix.
3. Proposed document/chunk/note/interpretation contracts.
4. Retrieval and CoE packet interface drafts.
5. Security, provenance, retention, and failure-boundary analysis.
6. A dependency-aware implementation plan with test gates and estimated resource costs.

**Exit criterion:** owner reviews and approves the architecture/interface proposal before any implementation or production data changes.
