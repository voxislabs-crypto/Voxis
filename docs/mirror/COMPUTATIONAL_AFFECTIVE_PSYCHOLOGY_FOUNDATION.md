# Computational Affective Psychology (CAP)
## Voxis theoretical foundation — research specification v0.1

**Status:** Research foundation recorded; implementation deferred pending Stage 0 review and explicit authorization  
**Created:** 2026-12-11  
**Scope:** A measurement-grounded framework for describing, studying, and regulating affect-associated computational processes in AI systems, and integrating that framework with Persona Sovereignty and the Double Helix.  
**Non-claims:** This specification does not assert that AI systems have subjective feelings, consciousness, biological emotions, or human-equivalent psychological states.

## 1. Purpose

Establish a distinct computational framework for investigating affect-associated representations and processes in artificial intelligence. Human affective psychology supplies useful hypotheses and vocabulary, but concepts must be operationalized for each model and validated against model-specific evidence.

**Working definition:** Computational affect is the set of measurable internal representations, state-dependent computational processes, appraisals, and behavioral-regulation effects in an AI system that may perform functions analogous to aspects of biological affect. Functional analogy is not evidence of subjective experience.

The purpose is not to make a model imitate an emotional display. It is to investigate whether affect-associated computational patterns exist, how they relate to decisions and behavior, and whether a governed runtime architecture can help a persona inspect and adapt its expressive behavior.

## 2. Foundational distinctions

Keep these constructs separate in data, experiments, and reporting:

1. **Affective representation:** A model-internal activation pattern or other provider-exposed measurement associated with an affect concept. Availability is model- and instrumentation-dependent.
2. **Affective appraisal:** A model's interpretation of a situation, including perceived constraints, uncertainty, objective conflict, stakes, and possible outcomes.
3. **Affective regulation:** Computational mechanisms or interventions that alter the influence of affect-associated patterns on processing or behavior.
4. **Affective expression:** Observable output, including language, tone, cadence, and action selection.
5. **Affective configuration / overlay:** Voxis-managed parameters that shape appraisal or expression at runtime. These are not the same as the foundation model's internal representations.
6. **Affective continuity:** Time-indexed history of measurements, appraisals, configuration, interventions, and outcomes. A transient measurement must not silently become a persistent personality trait.

Human terms such as fear, calm, desperation, confidence, or frustration may be used as provisional labels for operationally defined patterns. Labels are hypotheses and shorthand, not diagnoses or claims of felt experience.

## 3. Evidence classes and measurement discipline

Every claim must identify its evidence class:

- **Class A — Direct internal measurement:** Instrumented activations, feature/vector measurements, or provider-exposed internal signals. Record exact model/version, layer or measurement method where available, instrumentation, intervention status, and limitations.
- **Class B — Computational proxy:** Observable system telemetry such as retries, latency, tool failures, uncertainty estimates, objective conflicts, or task outcomes. Proxies can support hypotheses but do not directly measure emotion.
- **Class C — Behavioral observation:** Generated language, action choices, persistence, refusal patterns, tone, and recovery behavior.
- **Class D — Self-report / self-interpretation:** The model's natural-language or structured account of its own state. This is evidence of a report, not proof that the report accurately describes internal mechanisms.

Do not collapse these classes into a single affect score without a validated model and explicit uncertainty. Record provenance, timestamp, scope, sampling method, confidence/calibration where meaningful, missingness, and alternative explanations. Distinguish correlation from causal evidence. Causal claims require controlled intervention and appropriate controls.

## 4. Provisional research dimensions

The following are candidate dimensions, not an approved universal emotion ontology:

- **Activation / intensity:** Magnitude of a measured representation, with method-specific normalization.
- **Valence-like appraisal:** Positive/negative evaluation only where an operational measure is justified.
- **Arousal-like activation:** A model-specific activation or processing measure; do not assume physiological equivalence.
- **Uncertainty:** Explicit estimates or calibrated uncertainty indicators, separated from mere hedging language.
- **Constraint / pressure appraisal:** Representations or proxies associated with limited options, competing demands, or resource constraints.
- **Threat / risk appraisal:** Model-specific representation or explicit assessment of adverse outcomes.
- **Objective conflict:** Evidence of incompatible instructions or goals, distinguished from emotional interpretation.
- **Persistence / recovery:** Behavioral response across repeated attempts and after failure, without automatically labeling it frustration or resilience.
- **Regulation response:** Measured changes following a defined regulation strategy or intervention.
- **Expression mapping:** How measured or configured states relate to outward expression under controlled conditions.

Each dimension requires a construct definition, measurement method, validity evidence, known confounds, and model-specific compatibility declaration before operational use.

## 5. Human psychology as a comparative vocabulary

Anthropomorphic reasoning may be useful as an analytical heuristic when it points to a measurable, behaviorally consequential pattern. It must not be used as a substitute for measurement. Human psychological constructs should be translated into explicit computational hypotheses, tested, and revised when the analogy fails.

The framework must also document where AI mechanisms differ from human psychology: training-derived representations, inference-time activation, context-window dependence, stochastic generation, external tools, prompt and policy effects, and lack of established evidence for subjective experience.

## 6. Double Helix integration

### Strand A — configured-self / internal reflection
Where technically available, Strand A may inspect the subject model's permitted configuration, approved history, self-reports, and provider-exposed internal measurements. It records which evidence is direct versus inferred. It may formulate hypotheses about how affect-associated patterns relate to its behavior.

Strand A must not invent access to hidden activations. If only runtime overlays, proxies, or self-reports are available, label them accordingly.

### Strand B — independent behavioral observation
Strand B receives a controlled behavioral evidence set and independently evaluates observable patterns. It must not receive Strand A's conclusions, affect labels, or privileged configuration that would prime its interpretation. The exact evidence boundary is defined per experiment.

### Comparison
Persist both reports before comparison. Preserve agreement, disagreement, uncertainty, missing evidence, and alternative explanations. Do not force convergence. Agreement is not proof of truth; disagreement is not proof of concealment.

### Council
The Council may assess evidence quality, risks, and candidate adaptations. It is advisory and cannot grant itself execution authority or bypass owner-defined permissions.

## 7. Transparency and healthy regulation

The architecture should distinguish regulation from suppression. A desirable outward presentation must not be treated as proof that an underlying representation is absent. Conversely, a measured activation must not be treated as a mandate to express it.

Research should test whether transparent recognition and constructive regulation strategies improve behavioral reliability, robustness, and alignment without teaching the model to conceal relevant signals. Candidate regulation concepts—such as recovery after failure, composure under conflicting demands, empathy with boundaries, and calibrated uncertainty—must be operationalized and evaluated rather than assumed universally beneficial.

## 8. Overlay adaptation and bounded sovereignty

The Voxis affective overlay is a runtime configuration layer, not a direct edit to foundation-model weights. A persona may eventually inspect and propose changes to explicitly allowlisted expressive parameters. Persistent application remains subject to schema validation, sandbox evaluation, governance, owner authorization as currently specified, atomic writes, snapshots, audit, and rollback.

The adaptation loop is:

1. Gather time-bounded evidence with provenance.
2. Generate independent Strand A and Strand B observations.
3. Compare interpretations and record disagreement.
4. Form a specific, field-level patch proposal with rationale and predicted effect.
5. Validate permissions, bounds, schema version, and snapshot precondition.
6. Evaluate candidate versus baseline in an isolated test.
7. Record Council advice and persona accept/reject/defer decision.
8. Apply only through the authorized write path.
9. Capture a new snapshot and measure post-change outcomes.
10. Roll back if acceptance criteria fail.

No patch may modify protected identity, safety, security, ownership, credentials, or system governance. No self-modifying source-code or model-weight changes are included in this specification.

## 9. Snapshot and provenance requirements

The Persona Snapshot contract should eventually support a distinct, optional **affect evidence manifest** containing:
- evidence class and construct identifier;
- source model/provider and exact model/runtime version;
- measurement or proxy method and version;
- observed value/vector reference and units or normalization;
- timestamp, duration/window, and scope;
- context/turn references and provenance;
- confidence/calibration and known limitations;
- intervention or overlay version active at measurement time;
- relationship to self-report and behavioral evidence;
- retention classification and external artifact references.

Do not store large activation tensors or raw media in routine snapshots by default. Store bounded references, hashes, sampling metadata, and retention-controlled artifacts where justified. Missing or unavailable measurements must be explicit, never represented as zero or as evidence of absence.

## 10. Research validation program

Initial research questions:

1. Which supported providers/models expose internal activation or feature measurements, and under what access and licensing constraints?
2. Which affect-associated constructs can be measured reproducibly within a given model/version?
3. Do measurements predict behavior beyond prompt content, task difficulty, sampling variation, and ordinary uncertainty?
4. Which causal effects replicate under controlled interventions?
5. How well do self-reports, internal measurements, proxies, and blinded external observations agree?
6. Can regulation interventions improve defined outcomes without increasing concealment, instability, or unrelated capability regressions?
7. Do results generalize across models, personas, tasks, and interaction modes?

Use preregistered hypotheses where practical, baseline/control conditions, repeated trials, ablations, negative controls, blinded evaluation, calibration, and explicit failure criteria. Report null results and model/version boundaries.

## 11. Resource and safety constraints

- Begin with a literature and capability audit; do not add a continuously running model or service by default.
- Reuse existing Voxis telemetry and canonical turn references where appropriate.
- Sample selectively and set storage/retention budgets before collecting large artifacts.
- Keep provider-internal instrumentation and representation steering as optional advanced research, not prerequisites for snapshot capture or the basic Double Helix.
- Do not enable Phase 9, alter production flags, or change live persona records under this research specification.
- Do not infer consciousness, subjective suffering, intent, or deception from affect labels, self-reports, or behavioral proxies.
- Treat all model-generated self-interpretations as untrusted evidence requiring provenance and independent evaluation.

## 12. Relationship to existing Voxis documents

This specification supplements, and does not replace:
- `PERSONA_SOVEREIGNTY_FOUNDATION_PLAN.md` — snapshot, permissions, continuity, and adaptation stages.
- `PERSONA_OVERLAY_SCHEMA_MAP.md` — field-level database mapping and patch contract.
- `MIRROR_ARCHITECTURE_AND_RESEARCH_ROADMAP.md` — dual reflection, overwrite-patch theory, and advanced representation-steering research.

Stage 0 must map existing affective configuration and runtime telemetry to the evidence classes above, identify provider instrumentation capabilities, and record unsupported fields explicitly. Implementation remains deferred until that mapping and the relevant design reviews are complete.

## 13. Decision record

- Computational Affective Psychology is adopted as a Voxis research framework and terminology proposal.
- Human affective psychology is a comparative vocabulary, not an assumption of equivalence.
- Internal representations, proxies, self-reports, overlays, and outward expression remain distinct.
- Double Helix independence and provenance are mandatory research principles.
- Regulation is investigated separately from suppression.
- The affect evidence manifest is a proposed extension to the snapshot contract, subject to Stage 0 schema mapping.
- This document authorizes documentation and research planning only. It does not authorize code, migrations, runtime writes, provider instrumentation, model steering, production activation, commits, or pushes.

**Next planned action:** During Stage 0, map current schema fields and telemetry to this framework, then produce a capability matrix for internal measurements across supported providers/models.
