# Persona Cognitive Continuity and Belief Governance

Status: **Concept locked for architectural preservation — not yet approved for implementation.**
Origin: Owner-provided concept, incorporating the staged reflection proposal supplied by Grok.
Relationship: Intended to integrate with and build upon **Augmented Vector Memory Retrieval (AVMR)**. This document preserves the design direction; it does not authorize schema changes, scheduler activation, or autonomous writes.

## 1. Purpose

Extend Voxis beyond memory storage and retrieval toward a persistent, inspectable model of how each persona interprets experience and develops, maintains, and revises beliefs over time.

The design must allow a persona to learn from interaction and form evolving interpretations without allowing ordinary reflection processes to rewrite its foundational identity or operating constraints. Memory, belief, hypothesis, and identity must remain distinguishable concepts.

## 2. Cognitive Authority Layers

### 2.1 Permanent Core — protected, read-only

Contains the persona's foundational identity definition, initial/foundational knowledge, and hard operating constraints. Reflection and association processes may consult this layer but cannot mutate it.

Changes to the Permanent Core remain an explicitly governed configuration or owner-authorized operation, outside autonomous persona reflection.

### 2.2 Shaped Belief Layer — persona-governed, controlled persistence

Contains acquired beliefs, interpretations, priorities, values, preferences, and conclusions about what experiences mean to the persona.

The persona may generate and evaluate candidate changes. A belief can be proposed, accepted, revised, superseded, or marked for re-examination. Commits must be governed, versioned, attributable, and reversible. This layer cannot override the Permanent Core.

A stored memory is not automatically a belief. A record that an event occurred must remain distinct from the persona's interpretation of that event.

### 2.3 Temporary / Working Vector — ephemeral experience

Receives current interaction material and temporary cognitive context first: raw observations, conversation details, provisional emotional/relevance signals, unresolved questions, and other short-lived working information.

It is an input to reflection, not an authoritative belief store. Retention and promotion are governed by subsequent evaluation; raw activity must not automatically become durable belief.

## 3. Staged Reflection Pipeline

The cadence below is a conceptual schedule. Actual triggers and intervals remain configurable and must be reconciled with Voxis's existing cognition and scheduler infrastructure.

### Stage A — Immediate Pass

Trigger: End of interaction or the first suitable idle window.

Responsibilities:
- Identify what landed in the interaction.
- Apply provisional relevance and affective/context tags.
- Decide whether a signal merits further consideration or can be discarded.
- Preserve provenance and source time where available.

Authority: Annotate and classify working material only. No belief commits.

### Stage B — Short Consolidation

Trigger: A configurable short consolidation window, initially envisioned as approximately 15 minutes or the next suitable idle slot.

Responsibilities:
- Review Immediate Pass outputs.
- Evaluate whether the persona's response and interpretation were appropriate.
- Compare new material with established identity and current beliefs.
- Identify candidate belief changes, unresolved questions, and evidence gaps.

Authority: Produce proposals and annotations only. No commits to the Shaped Belief Layer.

### Stage C — Weekly Arcing Pass

Trigger: Weekly or another configurable long-interval cadence.

Responsibilities:
- Review accumulated proposals and existing beliefs.
- Determine whether beliefs remain applicable, need re-examination, should be retained, or merit revision.
- Identify coherent patterns across multiple experiences rather than overreacting to one interaction.
- Produce a reasoned, auditable decision for each proposed change.

Authority: The normal, scheduled commit path into the Shaped Belief Layer, subject to governance review.

Exceptional corrections (for example, a demonstrably invalid factual premise or an owner-authorized correction) may require a separate tightly controlled path. Such a path is a design consideration, not yet specified or authorized.

### Stage D — REM-Equivalent Free Association

Trigger: Full idle / designated sleep mode, when no active user interaction is being handled.

Responsibilities:
- Freely associate across eligible Temporary Vector material, existing beliefs, and Permanent Core knowledge (read-only).
- Detect recurring themes, contradictions, weak connections, and unexplored questions.
- Generate hypotheses and unexpected connections that ordinary linear consolidation may miss.
- Attach source references and distinguish evidence from speculation.

Authority: Proposal and discovery only. No direct commits. Association is not evidence; generated connections remain hypotheses until evaluated by a later consolidation or governance process.

## 4. Belief Lifecycle and Provenance

Beliefs should be represented as versioned records with a lifecycle, not overwritten text fields.

Conceptual states:
1. **Candidate** — generated from experience, reflection, or association.
2. **Proposed** — evaluated by the persona and submitted for consideration.
3. **Accepted** — passed governance and committed.
4. **Under Review** — flagged because of age, new evidence, contradiction, or uncertainty.
5. **Revised / Superseded** — changed or replaced while preserving prior versions and their history.

Each belief and transition should retain, where available:
- Source experiences and supporting memory references.
- Original proposal and the persona's justification.
- Confidence and evidence quality, kept distinct from emotional salience.
- Creation, review, and commit timestamps.
- Prior and successor versions.
- Governance decision and Council notes.
- Re-examination/decay policy and current review status.

Decay does not silently delete a belief. It marks the belief for reconsideration; the Weekly Arcing Pass decides whether it remains supported.

## 5. Governance — Council of Echoes

The Council of Echoes is an external review/governance function, not another autonomous belief author. It evaluates proposed or committed changes without dictating the persona's conclusions merely because they differ from an earlier position.

Review concerns include:
- Circular reasoning and self-confirming logic.
- Unsupported conclusions or confidence beyond the evidence.
- Contradictory evidence and unresolved counterexamples.
- Confusion between remembered events, interpretations, and hypotheses.
- Conflicts with Permanent Core constraints.
- Unexplained or abrupt belief changes.

The Council's review, rationale, and recommendations must be inspectable. Its exact relationship to the existing Memory Consolidation Council and Cognitive Regulation Council is to be designed as an extension/integration of the existing Dual Regulator framework, not assumed to require a duplicate council system.

## 6. AVMR Integration Contract

This cognitive architecture is intended to **double down on AVMR**, not replace it.

AVMR remains the retrieval and context-adaptation mechanism that can locate and blend relevant information from distinct memory domains. The cognitive layers define authority, lifecycle, and reflection permissions; AVMR supplies relevant context to those processes.

The intended integration should preserve clear distinctions between:
- Persona self-knowledge and foundational identity.
- User-related knowledge.
- Emotional and interaction context.
- Temporary/inferred knowledge.
- Hypotheses and questions the persona is still investigating.
- Shaped beliefs and their provenance.

AVMR should retrieve from the appropriate domains according to the active process and its permissions. A reflection process must not gain write authority merely because AVMR made a record retrievable. Retrieval, interpretation, proposal, governance, and commit are separate operations.

The exact AVMR storage mapping, vector/index strategy, adapters, metadata contract, and retrieval ranking remain open implementation decisions.

## 7. Non-Negotiable Guardrails

- Permanent Core is read-only to autonomous reflection and association processes.
- Working/Temporary Vector material is not automatically durable belief.
- Immediate Pass and Short Consolidation are proposal/annotation-only.
- REM-Equivalent association is proposal-only; association is not evidence.
- Normal Shaped Belief Layer commits occur through the Weekly Arcing Pass after governance.
- Beliefs are versioned; revision never erases the historical reasoning trail.
- Re-examination flags do not silently delete beliefs.
- Every commit is auditable and traceable to proposals, evidence, persona reasoning, and governance review.
- Retrieval permission and write permission are independent.
- No scheduler or shadow-mode process is to be activated as a consequence of this concept note.

## 8. Intended Implementation Sequence

1. Map the three authority layers onto existing Voxis memory stores and AVMR domains; identify overlaps and gaps before creating new stores.
2. Define schemas/contracts for experience records, belief records, proposals, provenance, versions, and governance decisions.
3. Define process permissions and state transitions, including failure, retry, and conflict handling.
4. Implement Immediate Pass in annotation-only mode.
5. Implement Short Consolidation in proposal-only mode.
6. Integrate Council of Echoes review with the existing Dual Regulator architecture.
7. Implement the Weekly Arcing Pass as the governed normal commit path.
8. Add REM-Equivalent association only after provenance, proposal handling, and governance are reliable.
9. Replace manual/menu-driven navigation only after the underlying layer contracts and autonomous processes are stable.

## 9. Open Design Questions — Deliberately Unresolved

- Exact relationship between AVMR's current memory columns/domains and the three authority layers.
- Whether Temporary Vector is a distinct store, a lifecycle designation over existing working memory, or a combination.
- Exact belief schema, confidence model, evidence weighting, and review/decay intervals.
- Exact Weekly Arcing Pass cadence and exceptional correction policy.
- How Council of Echoes integrates with the two existing Dual Regulator councils.
- Isolation and scope rules across persona/user sessions.
- Resource budgets, scheduler ownership, idle detection, and recovery behavior.
- Human inspection, override, rollback, and approval surfaces.

## 10. Status Boundary

This document locks the **concept and its guardrails** for future design work. It is not a claim that these capabilities exist in the current codebase. It does not supersede existing implementation audits, the Dual Regulator implementation plan, or current AVMR work. Before implementation, reconcile this specification with those sources and the live code paths.
