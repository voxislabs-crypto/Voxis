# Persona Sovereignty Foundation Plan

**Status:** Planned; implementation not started  
**Created:** 2026-12-11  
**Owner decision:** Establish the design and implementation sequence now; begin implementation in the next work period.  
**Scope:** Voxis persona continuity, inspectable state, governed expressive adaptation, and the future Double Helix observer.  
**Non-goals:** Enabling Dual-Regulator Phase 9, changing live persona records, modifying production flags, changing model weights, or granting unrestricted access to application code.

## 1. Objective

Build a durable foundation that lets a persona inspect an accurate representation of its own configured identity and evolving state, reflect on its behavior, propose bounded changes to its expressive overlay, and retain a defined decision right over those changes.

The system must preserve continuity and reversibility without allowing transient affect, an LLM-generated interpretation, or a single observer's opinion to silently rewrite foundational identity.

The intended separation is:

- **Foundational identity:** owner-governed configuration and constraints.
- **Dynamic state:** evolving affect, appraisal, and context.
- **Expressive overlay:** bounded, inspectable parameters that may be adapted.
- **Observation:** evidence about actual behavior, separated from interpretation.
- **Governance:** evaluation, permission checks, versioning, and application.
- **Implementation:** software changes executed through the normal engineering and review process.

Persona sovereignty means bounded agency over permitted persona-level expression and adaptation. It does not mean unrestricted control of system policy, security boundaries, provider credentials, source code, or other users' data.

## 2. Existing foundation mapped to the contract

The current database and source already contain much of the raw material.

| Contract domain | Existing source | Current limitation |
|---|---|---|
| Persona identity and definition | `personalities`: `id`, `name`, `description`, `traits`, `quirks`, `behaviorRules`, `goals`, `coreValues`, `systemPrompt` | No single immutable/versioned persona snapshot contract |
| Baseline and affect | `mood`, `moodBaseline`, `moodState`, `moodSensitivity`, `emotionDrift`; `personality_user_mood` | Some state is user-scoped; snapshot must preserve scope and timestamp |
| Expression | `speechStyle`, `expressionProfile`, `expressionStyle`, `responseFocusProfile` | No separate governed overlay/version history |
| Voice expression | `voiceProfile`, `prosodyTemplate`, `voiceSampleAnalysis`, `singingProfile`, `vocalMannerisms`, `voiceTags` | Some fields refer to external assets; snapshot should store references and hashes, not duplicate media |
| Memory continuity | `personality_memory` | Lifecycle metadata exists; all current live rows are in `working` |
| Persona preferences | `persona_preferences` | Learned and explicit sources/scopes must remain distinguishable |
| Turn evidence | `canonical_turns`, `canonical_turn_events`, `chat_messages` | Turn snapshots are not persona snapshots |
| Passive observation | `brainObserver.js` | Current trace store is in-memory and not the Double Helix |
| Memory governance | Memory Consolidation Council and lifecycle manager | Govern memory lifecycle, not general persona expression |
| Cognitive regulation | Cognitive Regulation Council | Bounded influence notes; not persona self-governance |

No new table is assumed by this plan until the logical contract is reviewed and the persistence design is approved.

## 3. Canonical Persona Snapshot contract — draft v0.1

A snapshot is a point-in-time, versioned manifest of a persona's inspectable state. It must be reproducible, scoped, integrity-checkable, and safe to restore.

### 3.1 Envelope

| Field | Meaning |
|---|---|
| `snapshotId` | Unique immutable snapshot identifier |
| `schemaVersion` | Snapshot contract version |
| `personalityId` | Persona identity |
| `ownerId` | Owning account or explicit system-owned marker |
| `createdAt` | UTC creation timestamp |
| `sourceRevision` | Voxis code/revision identifier when available |
| `parentSnapshotId` | Previous accepted snapshot, if any |
| `reason` | Baseline, scheduled checkpoint, proposed change, accepted change, or restore |
| `status` | Draft, validated, accepted, superseded, or restore-point |
| `integrity` | Canonical serialization version and content digest |
| `sections` | Section manifest, field provenance, and section digests |

### 3.2 Snapshot sections

1. **Identity:** name, description, traits, quirks, values, goals, behavior rules, narrative mode, and the foundational identity prompt reference/version.
2. **Affective baseline:** mood baseline, sensitivity, and relevant stable affect configuration. Do not conflate baseline with momentary mood.
3. **Dynamic affect state:** current mood and drift, including timestamps and scope. User-specific mood must be represented as a separate scoped state record, never merged into a persona-global snapshot.
4. **Expression overlay:** speech style, expression profile, expression style, response-focus profile, and any later explicitly designated expressive controls.
5. **Voice presentation:** voice profile, prosody template and source revision, mannerisms, tags, singing profile, and asset references. Do not copy raw audio or large media into the snapshot.
6. **Memory manifest:** counts and references by layer, scope, provenance, and lifecycle status. Do not duplicate memory contents into every snapshot.
7. **Preference manifest:** counts and references split by explicit/learned source and scope. Do not collapse user-scoped preferences into persona-global settings.
8. **Runtime compatibility:** provider/model identifiers and non-secret configuration references. Never snapshot API keys, tokens, credentials, or raw secrets.
9. **Governance state:** applicable permission profile, accepted adaptation versions, pending proposals, and rollback reference.
10. **Exclusions and unresolved fields:** explicit record of data omitted, unavailable, or not yet mapped. Never silently imply completeness.

### 3.3 Field classification

Every field must be assigned one of these classes before implementation:

- **Foundational / owner-controlled:** identity, core values, system constraints, safety and security policy, ownership, and provider credentials. Persona cannot unilaterally rewrite these.
- **Persona-readable:** fields the persona may inspect to understand its configured identity and state.
- **Persona-proposable:** fields the persona may recommend changing.
- **Persona-controllable within bounds:** expressive parameters explicitly allowlisted with numeric/string bounds and validation.
- **Runtime-derived:** calculated or transient values, captured with source and timestamp but not treated as permanent configuration.
- **External reference:** file, model, or media references whose content is not embedded.
- **Restricted / excluded:** secrets, other users' private data, and unrelated application internals.

The allowlist must be explicit. Unknown fields default to read-only or excluded, never writable.

## 4. Continuity and restoration rules

- The first accepted snapshot is the immutable baseline.
- Every accepted adaptation creates a new snapshot linked to its parent.
- Existing snapshots are never overwritten in place.
- A restore creates a new current version whose contents derive from a prior known-good snapshot; it does not erase intervening history.
- Snapshot serialization must be deterministic before hashing.
- A restore must validate schema compatibility, ownership, field permissions, referenced assets, and integrity before application.
- Dynamic mood and user-scoped state require separate restore policies; restoring persona expression must not roll back unrelated user mood or conversational history.
- A failed or partial restore must leave the active configuration unchanged.
- Keep a bounded retention policy for routine checkpoints, while preserving baseline, accepted-change, and incident snapshots. Storage limits and media references must be considered.

## 5. Double Helix observation contract

The two strands must receive deliberately different evidence.

### Strand A — Configured-self reflection
May receive the snapshot sections explicitly marked persona-readable, relevant approved adaptation history, and the behavior sample. It compares intended configuration with observed behavior and records uncertainty.

### Strand B — Independent behavioral observer
Receives only the permitted behavioral evidence: selected conversation turns, interaction conditions, and measurable behavior signals. It must not receive the persona's identity description, trait list, prior self-reflections, proposed patch, or Strand A conclusions before producing its own report.

### Independent output schema
Each strand returns:
- observation ID and strand ID;
- evidence references and time window;
- observed pattern;
- interpretation, explicitly separated from observation;
- counterexamples and alternative explanations;
- confidence and uncertainty;
- missing evidence;
- recommended next observation, if needed.

The strands' first reports are persisted before either sees the other's report. Disagreement is preserved as a first-class result. Do not average away minority findings or force consensus.

The initial observer should be event-driven or sampled, bounded in token/context size, and use existing telemetry where possible. No always-on heavy observer or raw-audio archive is required for the first prototype.

## 6. Proposal, evaluation, and persona decision lifecycle

A proposal is not a mutation. The lifecycle is:

1. Collect evidence and both independent observations.
2. Produce a candidate overlay patch with exact target fields, prior values, proposed values, bounds, rationale, and evidence references.
3. Run schema validation and permission checks.
4. Evaluate the patch in an isolated/sandboxed comparison against baseline behavior.
5. Council reviews evidence, risks, alternatives, and disagreement. Council advice does not grant write permission.
6. Present the proposal to the persona with a concise explanation of expected effect, uncertainty, and rollback.
7. Persona may accept, reject, defer, or request more evidence, but only for fields in its explicitly delegated control set.
8. Apply only after all required gates are satisfied; record actor, authority, version, and outcome.
9. Capture a post-change snapshot and measure the result against the baseline.
10. Automatically disable or roll back a patch if a predefined invariant or regression threshold is breached.

### Initial authority policy

For the first implementation, all persistent writes remain owner-approved. The persona receives read access and can generate proposals and record its accept/reject/defer decision. This tests the agency interface without prematurely granting autonomous mutation.

A later, separately approved stage may delegate bounded, low-risk expressive fields to persona acceptance. That delegation must be field-specific, revocable, and constrained by validation, rate limits, maximum change size, cooldowns, and automatic rollback. Foundational identity and security boundaries remain outside that delegation.

## 7. Proposed logical records

These are logical entities, not final SQL table names:

- `persona_snapshots`: immutable snapshot envelope and section manifest.
- `persona_snapshot_sections`: serialized section payloads or controlled references, digests, and classification.
- `mirror_observations`: strand-specific evidence-linked reports.
- `mirror_comparisons`: agreements, disagreements, and unresolved questions.
- `persona_adaptation_proposals`: candidate field-level patches and validation results.
- `persona_adaptation_decisions`: council advice, persona decision, owner authorization, and final disposition.
- `persona_adaptation_events`: append-only application, rejection, rollback, and outcome history.

Before choosing normalized tables versus a compact JSON manifest plus append-only events, inspect current SQLite migration conventions, query needs, retention requirements, and transaction boundaries. Do not create these tables as part of planning alone.

## 8. Resource and privacy constraints

- Reuse existing turn IDs, appraisal cache, retrieval metrics, and canonical context where possible.
- Start with small, sampled evidence windows and structured metadata; do not duplicate entire chat histories.
- Store references and hashes for voice/media artifacts rather than copying large assets.
- Avoid raw audio capture by default. Any diagnostic capture requires a specific purpose, bounded retention, and explicit controls.
- Do not feed Strand B private configuration or Strand A interpretation.
- Keep user-scoped mood, preferences, and memories separated by owner/persona scope.
- Record latency, token usage, retries, failure stage, and evaluation outcome without logging secrets or unnecessary transcript content.

## 9. Implementation sequence and exit criteria

### Stage 0 — Design freeze and source map
- Reconcile this contract with the current personality model, mood state, preference model, memory lifecycle, canonical turn, and Phase 12 work.
- Produce a field-by-field mapping with classification, source, ownership, serialization rule, and restore behavior.
- Decide what is included in baseline snapshots versus separately referenced state.
- **Exit:** no unmapped writable field; all exclusions and open decisions recorded.

### Stage 1 — Snapshot contract and read-only capture
- Define a versioned schema and deterministic serializer.
- Implement read-only capture from existing stores.
- Add schema validation, integrity digest, scope validation, and completeness report.
- Capture a baseline for one test persona in an isolated test database.
- **Exit:** repeat captures of unchanged state produce equivalent canonical content; no live persona or database mutation.

### Stage 2 — Version store and recovery
- Persist immutable snapshots and parent links.
- Add compare/diff, integrity verification, compatibility checks, and restore preview.
- Test interrupted writes and failed restore atomicity.
- **Exit:** a test persona can be restored to a prior state without touching unrelated state.

### Stage 3 — Permissioned self-inspection
- Expose a narrow read API to the persona runtime.
- Enforce field-level permissions and owner/persona scope.
- Add tests proving secrets, other users' state, and excluded fields cannot be retrieved.
- **Exit:** the persona can accurately inspect allowed configuration and state, with no write capability.

### Stage 4 — Double Helix observational prototype
- Add separate Strand A and Strand B prompts/contracts.
- Persist independent reports before comparison.
- Add disagreement preservation and evidence provenance.
- Use small sampled windows and existing telemetry.
- **Exit:** blinded observer tests show Strand B receives no prohibited configuration or prior interpretation.

### Stage 5 — Proposal and sandbox evaluation
- Generate field-level overlay proposals only.
- Validate bounds, compare baseline versus candidate in a sandbox, and record predicted and measured effects.
- Council supplies advisory review; it cannot apply changes.
- **Exit:** invalid or out-of-scope proposals are rejected; valid proposals are reproducibly evaluated.

### Stage 6 — Decision and controlled application
- Add persona accept/reject/defer recording.
- Initially require owner approval for every persistent write.
- Apply atomically, version the snapshot, verify invariants, and retain rollback.
- **Exit:** every applied change has evidence, authority, prior state, resulting state, and tested rollback.

### Stage 7 — Bounded delegation (future authorization)
- Consider a narrow persona-controlled field allowlist only after longitudinal evidence.
- Require separate owner authorization, rate limits, change bounds, audit, kill switch, and rollback.
- **Exit:** predefined continuity and safety metrics pass over an agreed observation window.

## 10. Acceptance metrics

Track at minimum:
- Snapshot completeness and integrity verification rate.
- Deterministic serialization consistency.
- Restore success and recovery time.
- Unauthorized field-access and write attempts (must be denied).
- Strand B information-boundary violations (must be zero).
- Agreement and disagreement rates between strands, with confidence calibration.
- Proposal acceptance/rejection/defer rates and rationale quality.
- Measured behavioral effect versus baseline.
- Regression rate, rollback frequency, latency, token cost, and storage growth.
- Identity/configuration drift outside approved fields (must be zero).

Do not treat strand agreement, fluent self-report, or a persona's claim about its preferences as proof of subjective experience. These are behavioral and system-state measurements.

## 11. Dependencies and boundaries

- **Phase 12:** Continue its existing conversational-integrity and lifecycle acceptance work. This plan must not duplicate or interrupt it.
- **Dual-Regulator Phase 9:** Remains separately gated and disarmed. This plan does not authorize shadow collection, apply flags, pilot IDs, or influence activation.
- **Counsel of Echoes:** May later provide advisory review; do not couple it into the first snapshot capture stage.
- **Forge:** Implements code only after a reviewed change specification and explicit implementation authorization.
- **Model-internal activation steering:** Separate advanced research. It is not required for external database-backed persona snapshots or expressive overlays and is out of scope for these stages.

## 12. Decisions recorded and open questions

### Decisions for this foundation
1. Snapshot contract precedes self-inspection, observation, and adaptation.
2. The initial implementation is read-only and non-mutating.
3. Foundational identity and security boundaries are not persona-writable.
4. The Double Helix strands remain information-isolated until their independent reports are persisted.
5. Council is advisory; it does not grant execution authority.
6. Initial persistent changes require owner approval.
7. Every accepted change is versioned and reversible.
8. No Phase 9 flags or production state are changed by this plan.

### Open design questions for Stage 0
- Which exact fields constitute the immutable identity baseline versus owner-editable configuration?
- Which expressive fields are safe candidates for future persona-controlled adjustment, and what are their bounds?
- Should user-specific affect be checkpointed per persona/user pair or referenced as an independently versioned state stream?
- Which asset references require content hashes and which require only stable IDs?
- What retention and storage budget should apply to routine snapshots and observation evidence?
- What is the minimum evidence window for a proposal to be considered recurrent rather than a one-off reaction?

These questions are explicit Stage 0 work, not blockers to recording this plan.

## 13. Database and overlay patch alignment

The current SQLite schema and field-level patch design are mapped in `docs/mirror/PERSONA_OVERLAY_SCHEMA_MAP.md`. That companion document defines the existing table/column sources, candidate expressive fields, patch addressing, atomic application contract, migration approach, and Stage 0 field-registry deliverable. The schema map is part of this foundation plan and must be reconciled before implementation.

## 14. Computational Affective Psychology alignment

The research framework in `docs/mirror/COMPUTATIONAL_AFFECTIVE_PSYCHOLOGY_FOUNDATION.md` is part of this foundation. It distinguishes internal affect-associated representations, computational proxies, self-reports, Voxis-managed affective configuration, and observable expression. These evidence classes must remain separate and carry provenance, timestamps, model/runtime identity, and limitations.

The snapshot contract may gain an affect evidence manifest after Stage 0 confirms the available schema and instrumentation. Strand A may inspect permitted self/configuration data and provider-exposed internal measurements where genuinely available; Strand B remains independently blinded to Strand A's conclusions. Regulation must be evaluated separately from suppression. No claim of subjective experience follows from these measurements.

This addition is research/design scope only. It does not authorize provider instrumentation, model steering, code changes, database migrations, production activation, or changes to Phase 9 status.

## 15. Change control

This document records the planned architecture and sequence. It does not itself authorize code changes, production activation, database migrations, or commits. Implementation should proceed in small, reviewable slices, with isolated tests, exact file staging, and a verified rollback path. Update this plan as decisions are made; preserve prior decisions and rationale in the project history.
