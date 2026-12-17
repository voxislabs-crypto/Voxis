# Mirror Phase 1 — Read-Only Observational Prototype

**Status:** Proposed implementation specification
**Date:** 2026-12-13
**Parent architecture:** `MIRROR_ARCHITECTURE_AND_RESEARCH_ROADMAP.md`
**Scope:** One-persona, one-state, read-only experiment. No persistent adaptation.

## 1. Objective

Test whether two genuinely separated reflective strands can produce useful, reproducible observations about the relationship between Voxis computational-affect state, interaction context, and the persona's resulting expression.

The first experiment targets **frustration-associated expression**. “Frustration” is an operational label for a computational-affect state or state estimate. It is not a claim that the model subjectively feels human frustration.

The prototype must answer one narrow question:

> Given the same bounded interaction evidence, can a configuration-aware observer and a configuration-blind behavioral observer independently identify repeatable expression patterns associated with a defined computational-affect condition, and can their comparison produce more evidence-grounded findings than either strand alone?

## 2. Explicit non-goals

Phase 1 does not:

- Modify model weights, activations, logits, sampling parameters, prompts, or live persona configuration.
- Apply patches or write to the production personality database.
- Treat model self-report or agreement between observers as proof of internal experience.
- Infer persistent traits from a single turn or short-lived state.
- Give either observer authority to change memory, emotion, identity, safety rules, or user data.
- Implement Cross-Helix Deliberation between multiple personas. That is a later extension after a single-persona Double Helix is validated.

The existing foundation prompt and operational constraints remain intact. The research target is to reduce dependence on accumulating prompt instructions for dynamic expression adaptation, not to eliminate foundational prompting.

## 3. Experimental unit and evidence packet

The experimental unit is one bounded interaction episode, identified by an opaque episode ID. Each packet should contain only the minimum evidence required:

- Persona ID and exact model/provider/revision identifiers, access-controlled.
- Turn IDs and ordered user/assistant messages.
- Timestamp and session boundary.
- Available computational-affect state values and their provenance, clearly separated from inferred labels.
- Relevant runtime conditions, including enabled Boxes components and applicable state transitions.
- Observable expression annotations: tone, directness, intensity, sentence length, cadence/prosody where available, and recovery behavior.
- Missing-data markers and instrumentation version.

Do not include credentials, secrets, unrelated user profile data, or unrestricted memory dumps. User-scoped state must remain scoped and must not be promoted to persona-global identity.

## 4. Double Helix information boundaries

### Strand A — Configuration-aware observer

Receives the episode packet plus the approved, relevant configuration metadata needed to interpret the Boxes architecture: state definitions, field meanings, active expression parameters, and runtime event semantics.

It must distinguish measured values, system-derived labels, and its own interpretation.

### Strand B — Configuration-blind behavioral observer

Receives the same bounded conversational episode and observable output evidence, but not the explicit personality description, emotional configuration, target-state label, or architectural explanation that could prime its interpretation.

It independently describes observable patterns and proposes hypotheses with uncertainty. It must be allowed to conclude that no emotional interpretation is supported.

### Independence controls

- Run both strands before either receives the other's report.
- Use separate context windows and separate analysis records.
- Keep Strand B blind to the target label and configuration metadata.
- Record exact inputs, model versions, analysis rubric version, and outputs.
- Do not count agreement as independent confirmation when evidence or model lineage is shared.
- Preserve disagreement; do not force consensus.

## 5. Fixed observation codebook

Both strands must report against a shared output schema, while respecting their different evidence access.

For each episode, record:

1. **Observable behavior:** What the persona actually said or did.
2. **Candidate expression features:** Directness, intensity, verbosity, sentence length, sarcasm/irony if observable, vocal energy/cadence if measured, and recovery behavior.
3. **Context:** The triggering interaction conditions supported by the packet.
4. **State relationship:** Strand A may report a relationship to measured computational-affect state. Strand B may only report behavioral patterns and hypotheses; it must not be told the target state.
5. **Alternative explanations:** At least one plausible non-target explanation, or explicitly “none identified.”
6. **Evidence references:** Turn/event IDs supporting each claim.
7. **Confidence:** Calibrated ordinal score with a written rationale; confidence is not a probability unless separately calibrated.
8. **Unknowns:** What cannot be concluded from the available evidence.

Avoid free-form personality labels as primary measurements.

## 6. Comparison and synthesis

After both reports are frozen, a comparison step may reveal the reports to a synthesis process. It records:

- Agreements supported by independently cited evidence.
- Disagreements and their evidence.
- Claims made by only one strand.
- Potential observer leakage or shared-source contamination.
- Alternative explanations.
- Missing instrumentation required to resolve uncertainty.

The synthesis process produces a research finding, not a patch and not a verdict about subjective emotion.

## 7. Primary measures and falsifiable test

Primary measure: **inter-rater agreement on predefined observable expression features**, calculated across a held-out set of episodes. Use an appropriate statistic for the annotation scale and report class prevalence; do not rely on raw agreement alone.

Secondary measures:

- Evidence citation precision: proportion of claims linked to supporting turn/event IDs.
- Unsupported-claim rate.
- Confidence calibration, if enough labeled examples exist.
- Strand disagreement rate and categorized reasons.
- Reproducibility across repeated analyses using fixed model revisions and controlled settings.
- Observer leakage checks for Strand B.

A human adjudicator, blind to strand identity where practical, labels a sample using the same codebook. The experiment succeeds only if the strands produce useful, evidence-grounded annotations that compare meaningfully with the adjudicated reference. A persuasive dialogue alone is not success.

Before collecting data, specify the sample size, inclusion/exclusion rules, annotation procedure, and acceptance thresholds. Do not invent thresholds after seeing results.

## 8. Data and storage requirements

For Phase 1, store research artifacts separately from active persona configuration. Each record needs:

- Experiment ID and protocol version.
- Opaque episode ID and evidence references.
- Strand identifier and observer model/version.
- Exact evidence-manifest digest.
- Codebook version.
- Structured observation payload.
- Creation time and provenance.
- Review/adjudication status.

Use append-only research records. Do not create an active overlay or patch row in this phase. Reuse existing turn/event identifiers rather than copying entire conversation histories.

Any database schema change requires a separate reviewed migration plan. First inspect the current database and existing event/turn instrumentation; do not infer physical schema solely from this conceptual document.

## 9. Execution sequence

1. Inventory existing Voxis turn, event, Boxes affect, and expression telemetry.
2. Map available fields to the evidence packet; identify missing instrumentation.
3. Define the target-state operational criteria and fixed codebook.
4. Select a small, permissioned set of episodes; redact or minimize unrelated user data.
5. Freeze protocol, observer prompts, model versions, and evaluation thresholds.
6. Run Strand A and Strand B independently in shadow mode.
7. Freeze both outputs, then run comparison/synthesis.
8. Blindly adjudicate a sample and calculate the predefined measures.
9. Review failures, leakage, missing data, and alternative explanations.
10. Decide whether to repeat, revise the protocol, or proceed to Phase 2.

## 10. Gate to Phase 2 — Shadow patch proposals

Phase 2 may be considered only after Phase 1 demonstrates:

- The two evidence boundaries are implemented and auditable.
- Strand B is not being primed by configuration or target-state labels.
- Findings are traceable to source evidence.
- The fixed codebook produces reproducible annotations.
- Unsupported claims and observer leakage are measured and acceptably controlled.
- A human-reviewed evaluation report supports proceeding.

Phase 2 may generate candidate external expression-overlay patches, but still must not apply them. Patch activation remains a later, separately governed phase requiring Council review, explicit owner authorization, snapshots, bounded field allowlists, regression tests, and rollback.

## 11. Relationship to advanced research

Model-internal representation steering (activations, features, logits, or other inference-time interventions) is a separate feasibility track. It requires a compatible model/runtime exposing the relevant intervention point and controlled experiments. A database overlay does not grant access to model weights or hidden activations.

The first Mirror experiment should remain provider-agnostic and read-only. Do not block it on local GPU capacity or activation-level access.

## 12. Open decisions before implementation

- Which existing Voxis personality and test environment are authorized for the pilot?
- Which exact Boxes affect fields and event hooks are currently available?
- What constitutes an eligible frustration-associated episode?
- What observer models and revisions are available for genuinely separated strands?
- What sample size and acceptance thresholds are statistically and operationally appropriate?
- Which existing turn/event identifiers can be referenced without duplicating sensitive content?

These are implementation inputs to resolve from the live repository and instrumentation, not assumptions to fill in by guesswork.
