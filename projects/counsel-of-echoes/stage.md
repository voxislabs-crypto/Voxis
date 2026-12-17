# Counsel of Echoes

**Status:** In progress
**Updated:** 2026-12-14T08:51:32.660Z
**Version:** 17

## Summary

Secondary application that extends the Voxis ecosystem through multi-agent orchestration. CoE has two strategic experiences: a theatrical Round Table where users select expressive Voxis personas to debate any topic, and a serious Engineering Council where three heterogeneous LLMs analyze code/architecture, challenge alternatives, and produce actionable recommendations for human-authorized Forge execution. Current implementation remains a three-seat deliberation system with typed proposals, critique, synthesis, conversation routing, optional evidence gathering, evaluation, and streamed UI; dynamic persona loading and adaptive conversational orchestration are planned.

## Completion criteria

The three-seat council reliably routes explicit deliberation requests, gathers and traces evidence when enabled, produces auditable verdicts, and passes its defined regression/evaluation criteria.

## Work items

### Benchmark three 1B-class seat models

- **Type:** task
- **Status:** Planned
- **Parent:** 10755167-2a92-4098-9ce8-8f79bed59665
- **Acceptance criteria:** Record the relevant artifact or test result. Implemented requires artifact evidence; Verified requires a successful test or explicit human verification; Completed requires explicit acceptance criteria and evidence.

Evaluate whether three small models can independently perform Strategist, Analyst, and Chaos Gremlin roles; human remains the inquiry/conversation seat, not a model seat.

### Theatrical Round Table with configurable persona participants

- **Type:** task
- **Status:** Planned
- **Parent:** d5c3d5af-c407-4c0d-9a05-048a80761389
- **Acceptance criteria:** A design and test plan supports three configurable participant slots, stable identity manifests, provider-independent persona routing, direct cross-seat replies, dynamic rounds, optional chaos injection, and no mandatory vote or verdict for playful discussions.

Create a public-facing debate experience where users select three Voxis personas (fictional, historical, original, or user-created) and watch them interact with expressive identity, humor, disagreement, and personality. Seat identity must be independent of fixed functional titles.

### Three-seat deliberation runtime

- **Type:** phase
- **Status:** In progress
- **Parent:** Project root
- **Acceptance criteria:** Define and satisfy explicit scope-specific acceptance criteria before marking this item Completed; attach implementation or verification evidence appropriate to the status.

Strategist, Analyst, and Chaos Gremlin proposal/critique/synthesis loop with typed contracts and streamed events.

### Conversation routing and chamber orchestration

- **Type:** phase
- **Status:** In progress
- **Parent:** Project root
- **Acceptance criteria:** Define and satisfy explicit scope-specific acceptance criteria before marking this item Completed; attach implementation or verification evidence appropriate to the status.

Persistent conversations, confirm-first routing, explicit convene, and separation between ordinary answers and chamber runs.

### Engineering Council for multi-model technical deliberation

- **Type:** task
- **Status:** Planned
- **Parent:** d5c3d5af-c407-4c0d-9a05-048a80761389
- **Acceptance criteria:** The output distinguishes findings, assumptions, alternatives, trade-offs, risks, recommended approach, validation plan, and unresolved questions. No council verdict automatically authorizes code changes.

Provide a serious mode where three independently configured LLMs examine a codebase or architecture question, challenge alternatives, compare strengths and weaknesses, and produce options plus a recommended implementation approach.

### Measure quality and latency by seat

- **Type:** task
- **Status:** Planned
- **Parent:** 10755167-2a92-4098-9ce8-8f79bed59665
- **Acceptance criteria:** Record the relevant artifact or test result. Implemented requires artifact evidence; Verified requires a successful test or explicit human verification; Completed requires explicit acceptance criteria and evidence.

Compare proposal quality, critique usefulness, synthesis quality, latency, memory use, and failure behavior against the current baseline.

### Evidence research and source adapters

- **Type:** phase
- **Status:** In progress
- **Parent:** Project root
- **Acceptance criteria:** Define and satisfy explicit scope-specific acceptance criteria before marking this item Completed; attach implementation or verification evidence appropriate to the status.

Optional shared evidence bundle from Wikipedia, Reddit, and scholarly sources with safe-fetch, caps, and provenance.

### Non-voting intelligent debate orchestrator

- **Type:** task
- **Status:** Planned
- **Parent:** d5c3d5af-c407-4c0d-9a05-048a80761389
- **Acceptance criteria:** Deterministic controller owns turn caps, cancellation, authorization, and termination; non-voting moderator recommends next discussion state. The system supports convergence, principled disagreement, and unresolved closure without forced consensus or endless loops.

Implement a hybrid deterministic/LLM moderation layer that monitors progress, schedules responses, tracks references and opinion changes, detects repetition/stagnation, issues a soft closing signal, and enforces a bounded final-turn budget without dictating participant opinions.

### Test staged model-size escalation

- **Type:** task
- **Status:** Planned
- **Parent:** 10755167-2a92-4098-9ce8-8f79bed59665
- **Acceptance criteria:** Record the relevant artifact or test result. Implemented requires artifact evidence; Verified requires a successful test or explicit human verification; Completed requires explicit acceptance criteria and evidence.

If 1B models fail role-specific thresholds, test the next model size per seat rather than scaling every seat simultaneously.

### Evaluation, regression, and auditability

- **Type:** phase
- **Status:** In progress
- **Parent:** Project root
- **Acceptance criteria:** Define and satisfy explicit scope-specific acceptance criteria before marking this item Completed; attach implementation or verification evidence appropriate to the status.

Council-versus-baseline evals, blind review, regression reporting, persisted traces, and claim resolution.

### Voxis participant registry and API adapter

- **Type:** task
- **Status:** Planned
- **Parent:** d5c3d5af-c407-4c0d-9a05-048a80761389
- **Acceptance criteria:** A versioned participant manifest and adapter define identity, capabilities, invocation, streaming, cancellation, session context, memory scope, health, telemetry, and error handling. CoE remains an API consumer; Voxis remains the persona runtime.

Replace hardcoded assumptions about participant identity with a registry that can discover and assign Voxis personas to theatrical seats while preserving provider/model assignments for technical council seats.

### Provider and local inference qualification

- **Type:** phase
- **Status:** In progress
- **Parent:** Project root
- **Acceptance criteria:** Define and satisfy explicit scope-specific acceptance criteria before marking this item Completed; attach implementation or verification evidence appropriate to the status.

Independent seat assignments, provider connectivity, Ollama/local model support, and model qualification.

### Structured engineering recommendation and Forge handoff

- **Type:** task
- **Status:** Planned
- **Parent:** d5c3d5af-c407-4c0d-9a05-048a80761389
- **Acceptance criteria:** Packet includes objective, repository scope, current-state evidence, competing approaches, rationale, affected files/systems, implementation sequence, tests, rollback, risks, and unresolved decisions. A human approval is required before Forge implementation; no verdict directly triggers execution.

Produce a traceable engineering packet from council deliberation that can be reviewed and explicitly authorized for Voxis Forge implementation.

### Dual-mode council experience and intelligent debate orchestration

- **Type:** phase
- **Status:** Planned
- **Parent:** Project root
- **Acceptance criteria:** Reviewed architecture separates theatrical and technical policies, supports three configurable participant slots, preserves three-seat formal voting where applicable, defines non-voting orchestrator responsibilities, dynamic debate states, turn budgets, identity expression, chaos opportunities, and unresolved-disagreement closure. Existing conversation routing and authorization boundaries remain intact.

Evolve CoE into two coordinated experiences: a theatrical public Round Table with configurable Voxis personas, and a serious multi-model Engineering Council for architecture/code deliberation. Add an intelligent non-voting orchestrator that manages conversational progression, participant threading, adaptive rounds, and bounded closure without dictating opinions or forcing consensus.
