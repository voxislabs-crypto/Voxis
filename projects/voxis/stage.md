# Voxis

**Status:** In progress
**Updated:** 2026-12-17T00:32:04.203Z
**Version:** 40

## Summary

Foundational, provider-independent persona and intelligence platform for creating, tuning, testing, hosting, and serving portable AI identities across websites, applications, games, voice systems, councils, and physical devices. Voxis owns identity/personality, cognition, memory, voice, capabilities, runtime, and API distribution. Phase 12 conversational integrity and memory lifecycle acceptance was completed and owner-signed on 2026-12-17; legacy-memory migration remains deferred and Dual-Regulator Phase 9 remains separately disarmed and unauthorized. Active engineering tracks include V2 persona identity, voice/prosody, memory governance, Mirror research, vision, multimodal interaction, and external API distribution.

## Completion criteria

The V2 engine can create and modify personas, preserve their identity and state through text and voice turns, and pass the agreed persona, memory, voice, and lifecycle acceptance tests.

## Work items

### V2 persona engine and identity

- **Type:** phase
- **Status:** In progress
- **Parent:** Project root
- **Acceptance criteria:** Define and satisfy explicit scope-specific acceptance criteria before marking this item Completed; attach implementation or verification evidence appropriate to the status.

Core persona creation, editing, persistence, and runtime identity contracts.

### Complete observational Mirror prototype

- **Type:** task
- **Status:** Planned
- **Parent:** c9db641b-1d2e-4c20-ac06-0c0dbf3ea29c
- **Acceptance criteria:** Record the relevant artifact or test result. Implemented requires artifact evidence; Verified requires a successful test or explicit human verification; Completed requires explicit acceptance criteria and evidence.

Establish the read-only observation path and baseline measurements before any parameter intervention.

### Real-controller text/voice lifecycle parity acceptance

- **Type:** task
- **Status:** Verified
- **Parent:** f2e3f0be-9bd5-4d80-8d6c-3c788a778c8a
- **Acceptance criteria:** Record the relevant artifact or test result. Implemented requires artifact evidence; Verified requires a successful test or explicit human verification; Completed requires explicit acceptance criteria and evidence.

Real-controller text/voice lifecycle parity acceptance passed. The focused acceptance exercises the actual text and tracked-voice controllers, equal canonical context and shared persona prompt sections, common canonical lifecycle transitions, memory-learning provenance, and simulated playback acknowledgement.

### Review shadow logs with a human

- **Type:** task
- **Status:** Planned
- **Parent:** 0b0d8afb-a2eb-43d2-8a7b-68b3a21de58c
- **Acceptance criteria:** Record the relevant artifact or test result. Implemented requires artifact evidence; Verified requires a successful test or explicit human verification; Completed requires explicit acceptance criteria and evidence.

Inspect memory and cognitive council shadow recommendations before enabling any apply path.

### Conversational integrity and memory lifecycle

- **Type:** phase
- **Status:** Completed
- **Parent:** Project root
- **Acceptance criteria:** Complete-turn lifecycle and text/voice parity acceptance pass; historical canonical-turn disposition is explicitly approved and records remain unchanged; lifecycle ownership architecture is explicitly approved; focused regression and live matched semantic-appraisal provider-telemetry acceptance pass; final owner sign-off is recorded. Legacy-memory migration is explicitly deferred and Dual-Regulator Phase 9 remains independently gated.

Phase 12 accepted and closed on 2026-12-17. Real-controller text/voice lifecycle parity is verified; historical turn disposition and thin-adapter/shared-service architecture are owner-approved; required live semantic-appraisal provider telemetry acceptance passed; final owner sign-off is recorded. Legacy-memory migration/quarantine review remains deferred and outside this phase. Dual-Regulator Phase 9 remains disarmed and unauthorized.

### Define persona overlay schema mapping

- **Type:** task
- **Status:** Planned
- **Parent:** c9db641b-1d2e-4c20-ac06-0c0dbf3ea29c
- **Acceptance criteria:** Record the relevant artifact or test result. Implemented requires artifact evidence; Verified requires a successful test or explicit human verification; Completed requires explicit acceptance criteria and evidence.

Map affective/persona concepts to explicit schema fields and document ownership and reversibility.

### Follow-up: broader matched-window telemetry sample

- **Type:** task
- **Status:** Planned
- **Parent:** Project root
- **Acceptance criteria:** Record the relevant artifact or test result. Implemented requires artifact evidence; Verified requires a successful test or explicit human verification; Completed requires explicit acceptance criteria and evidence.

Optional post-Phase-12 diagnostic follow-up. The required live semantic-appraisal telemetry acceptance passed on one exact matched text/voice pair; a broader sample may be collected later for statistical confidence. This follow-up is not a Phase 12 closure blocker.

### Select one pilot personality

- **Type:** task
- **Status:** Planned
- **Parent:** 0b0d8afb-a2eb-43d2-8a7b-68b3a21de58c
- **Acceptance criteria:** Record the relevant artifact or test result. Implemented requires artifact evidence; Verified requires a successful test or explicit human verification; Completed requires explicit acceptance criteria and evidence.

Choose and record the one personality for a controlled memory-transition pilot.

### Dual-regulator memory and cognitive councils

- **Type:** phase
- **Status:** Planned
- **Parent:** Project root
- **Acceptance criteria:** Define and satisfy explicit scope-specific acceptance criteria before marking this item Completed; attach implementation or verification evidence appropriate to the status.

Phases 0–8 exist in shadow-capable code; Phase 9 controlled activation has not started. Keep all apply flags off pending human review.

### Enable memory transition apply only

- **Type:** task
- **Status:** Planned
- **Parent:** 0b0d8afb-a2eb-43d2-8a7b-68b3a21de58c
- **Acceptance criteria:** Record the relevant artifact or test result. Implemented requires artifact evidence; Verified requires a successful test or explicit human verification; Completed requires explicit acceptance criteria and evidence.

If shadow review passes, enable validated memory transitions for the selected personality while influence notes remain off.

### Historical voice-record disposition

- **Type:** task
- **Status:** Completed
- **Parent:** f2e3f0be-9bd5-4d80-8d6c-3c788a778c8a
- **Acceptance criteria:** Owner explicitly approves retention and documented classification of all 12 nonterminal records; terminal interrupted records remain distinct; no records are mutated.

Owner-approved disposition: preserve all 12 nonterminal canonical turn records unchanged. Six owner-7/personality-7 records remain probable historical test artifacts with provenance unverified; six owner-8 voice records remain unresolved generated-but-unacknowledged deliveries. The separate 16 terminal interrupted records remain distinct and unchanged. No repair or database mutation was authorized.

### Specify intervention safety and rollback

- **Type:** task
- **Status:** Planned
- **Parent:** c9db641b-1d2e-4c20-ac06-0c0dbf3ea29c
- **Acceptance criteria:** Record the relevant artifact or test result. Implemented requires artifact evidence; Verified requires a successful test or explicit human verification; Completed requires explicit acceptance criteria and evidence.

Define bounded changes, provenance, validation, rollback, and separation between observation and modification.

### Complete-turn lifecycle architecture decision

- **Type:** task
- **Status:** Completed
- **Parent:** f2e3f0be-9bd5-4d80-8d6c-3c788a778c8a
- **Acceptance criteria:** Owner approves a documented lifecycle ownership decision that preserves channel-specific transport/delivery adapters and assigns shared lifecycle behavior to common services, without adding another orchestration layer.

Architecture decision approved: channel-specific text and voice controllers remain thin adapters; shared services own common accepted-turn lifecycle behavior. No additional orchestration layer is authorized.

### Keep cognitive influence apply disabled

- **Type:** task
- **Status:** Planned
- **Parent:** 0b0d8afb-a2eb-43d2-8a7b-68b3a21de58c
- **Acceptance criteria:** Record the relevant artifact or test result. Implemented requires artifact evidence; Verified requires a successful test or explicit human verification; Completed requires explicit acceptance criteria and evidence.

Preserve the independent influence-note gate until separately reviewed and authorized.

### Mirror architecture and affective mapping

- **Type:** phase
- **Status:** Planned
- **Parent:** Project root
- **Acceptance criteria:** Define and satisfy explicit scope-specific acceptance criteria before marking this item Completed; attach implementation or verification evidence appropriate to the status.

Research and prototype the Mirror approach for observing and modifying affective/persona representations; preserve observational-versus-intervention boundaries.

### Phase 12 final owner sign-off

- **Type:** task
- **Status:** Completed
- **Parent:** f2e3f0be-9bd5-4d80-8d6c-3c788a778c8a
- **Acceptance criteria:** Owner explicitly confirms Phase 12 acceptance after the required lifecycle, historical-record disposition, architecture, regression, and matched live semantic-appraisal telemetry gates are documented as passing. Deferred work and authorization boundaries remain explicit.

Final owner acceptance received on 2026-12-17. Phase 12 is signed off for closure. Deferred legacy-memory migration/quarantine work remains outside this acceptance; Dual-Regulator Phase 9 remains disarmed and unauthorized.

### Provider-independent persona runtime and external API distribution

- **Type:** milestone
- **Status:** Planned
- **Parent:** cfd4d6cd-b719-4a4a-9e32-762fc4ca54f8
- **Acceptance criteria:** A reviewed versioned API/SDK contract defines persona discovery, manifest/capabilities, sessions, messages, streaming, cancellation, memory scope, tool authorization, tenant isolation, telemetry, provider adapters, versioning, and failure behavior. No claim of implementation until integration tests demonstrate it.

Define the production boundary that lets Voxis create, tune, test, host, and serve portable personas to external websites, applications, games, voice systems, councils, and physical devices. Persona identity, personality, memory, cognition, voice, and authorized capabilities must remain independent of provider, frontend, and deployment target.

### Voice, prosody, and live-call pipeline

- **Type:** phase
- **Status:** In progress
- **Parent:** Project root
- **Acceptance criteria:** Define and satisfy explicit scope-specific acceptance criteria before marking this item Completed; attach implementation or verification evidence appropriate to the status.

TTS/STT, prosody extraction and mapping, chunk playback, SFX, voice modules, latency and capture integrity.

### Read-only Merlin integration audit and adapter proposal

- **Type:** task
- **Status:** Planned
- **Parent:** cfd4d6cd-b719-4a4a-9e32-762fc4ca54f8
- **Acceptance criteria:** Deliver a read-only architecture audit and interface proposal identifying reusable services, ownership, data flows, security/privacy boundaries, migration implications, and sequencing. No source files or schemas are changed until the owner reviews and explicitly approves the implementation plan.

Audit the actual Voxis and Merlin repositories and define how Merlin's astrology/transit, MBTI/personality-fusion, Oracle, and user-context capabilities can inform Voxis interactions through a bounded adapter. Preserve separate databases initially and explicit user consent/ownership boundaries.

### Vision and multimodal interaction

- **Type:** phase
- **Status:** Planned
- **Parent:** Project root
- **Acceptance criteria:** Define and satisfy explicit scope-specific acceptance criteria before marking this item Completed; attach implementation or verification evidence appropriate to the status.

Visual observation, frame discernment, interaction core, and evidence-bounded visual memory.

### Decouple persona identity, functional perspective, and inference provider

- **Type:** task
- **Status:** Planned
- **Parent:** cfd4d6cd-b719-4a4a-9e32-762fc4ca54f8
- **Acceptance criteria:** A versioned identity contract separates persona identity, authored personality, runtime state, provider/model binding, application role/perspective, capability grants, and presentation. Tests demonstrate provider reassignment and role changes do not mutate identity or cross authorization boundaries.

Ensure a persona's persistent identity and personality are not defined by its current LLM provider, model, consuming application, or temporary functional assignment. Applications may assign task-specific perspectives or capabilities without permanently role-locking the identity. Provider swaps must not erase persona identity or authorized memory continuity.
