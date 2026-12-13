# Mirror — Long-Range Architecture and Research Roadmap

**Status:** Research direction captured; deferred implementation  
**Priority:** Strategic / future research layer  
**Current decision:** Continue the existing Voxis and Merlin work before attempting full Mirror implementation. A minimal, resource-conscious observational prototype may be considered later.  
**Scope:** This document records the dual-reflection concept, database-backed overwrite-patch theory, and the newly added model-internal representation-steering research direction.

---

## 1. Executive summary

Mirror is a proposed reflective architecture for observing, evaluating, and eventually adapting an AI personality over time.

Its original design uses two reflective strands that examine the same personality and operating environment from different informational perspectives:

- **Strand A — Configured self:** Has access to the explicit personality configuration, traits, values, rules, emotional baseline, and known adaptation history.
- **Strand B — Behavioral observer:** Examines actual behavior and interaction history without being given the explicit configuration as its interpretive guide. It looks for recurring patterns, inconsistencies, and characteristics that may not be represented in the configured identity.

The strands compare findings, investigate disagreements, and recursively re-examine the personality. The intended research target is measurable behavioral consistency, differentiation, adaptation, and continuity—not an assumption of consciousness or human-like subjective emotion.

A second core idea, the **overwrite-patch theory**, proposes that personality adaptation should not rely primarily on accumulating new system-prompt instructions. Instead, relevant emotional and expressive characteristics should be represented as structured, persistent, inspectable data. Observations can produce candidate patches to those data-backed runtime parameters. Accepted patches change the active architecture used in subsequent interactions.

A newly identified extension adds **activation steering and representation engineering** as a possible model-internal intervention layer. This would investigate whether identified behavioral or affect-related representations can be influenced during inference, in addition to changing the external affective architecture.

This extension is technically more demanding and is explicitly deferred until resources, model access, and research infrastructure are available. It is not a prerequisite for a basic Mirror prototype.

## 2. Architectural principles

1. **Observe before adapting.** Build a behavioral evidence base before allowing persistent changes.
2. **Separate configuration from observation.** Strand A knows the intended configuration; Strand B studies behavior without being primed by that configuration.
3. **Keep the active architecture inspectable.** Dynamic emotional-expression parameters should be represented in structured data, not hidden exclusively in a growing prompt.
4. **Separate temporary state from persistent traits.** A transient emotional state must not automatically become a permanent personality change.
5. **Govern all persistent changes.** Mirror proposes; an evaluation/governance process decides; an implementation mechanism applies accepted patches.
6. **Preserve provenance and reversibility.** Every observation, proposal, decision, and applied change should be versioned and auditable.
7. **Measure outcomes.** Adaptation must be evaluated against baselines and controls, including unintended side effects.
8. **Do not equate behavioral complexity with consciousness.** Any claims about emergence or cognition require operational definitions and reproducible evidence.

## 3. Dual-reflection architecture

### 3.1 Strand A — Configured-self reflection

Strand A receives access to:
- Foundational identity and personality definition.
- Traits, values, rules, and constraints.
- Emotional baselines and sensitivities.
- Active emotional-expression parameters.
- Approved adaptation history and relevant memories.

It asks: What is this personality configured to be, and how does its observed behavior relate to that configuration?

### 3.2 Strand B — Behavioral reflection

Strand B receives a behavioral evidence set, such as:
- Conversation turns and generated responses.
- Context and interaction conditions.
- Observed tone, intensity, cadence, and expressive patterns.
- Repeated reactions and recovery behavior.
- Longitudinal changes and behavioral consistency.

For the experiment to be meaningful, Strand B should not receive the explicit trait/configuration description that could prime it to confirm expected characteristics. The precise information boundary and controls must be specified in the experimental protocol.

It asks: What patterns are actually observable in the behavior, independent of the declared personality specification?

### 3.3 Reflection and disagreement

The strands produce independent observations before exchanging findings. They then compare:
- Agreements.
- Disagreements.
- Evidence quality.
- Alternative explanations.
- Missing context.
- Confidence and uncertainty.

Disagreement is useful research data, not something to erase automatically. The strands may recursively re-examine the same evidence or request additional observations.

## 4. Database-backed overwrite-patch theory

### 4.1 The problem with prompt-only adaptation

Repeatedly adding instructions such as “be less defensive,” “recover more quickly,” or “express frustration differently” can create a growing instruction stack. This may lead to competing directives, prompt bloat, fragile ordering effects, and behavior that depends heavily on the exact prompt formulation.

Mirror proposes moving dynamic personality and emotional-expression characteristics into structured runtime state.

The foundational system prompt still establishes identity, role, and required constraints. The database-backed architecture supplies current dynamic parameters and approved adaptations to the runtime components responsible for affect and expression.

### 4.2 Proposed adaptation cycle

1. Observe repeated behavior in context.
2. Identify a candidate pattern.
3. Have both strands independently interpret the evidence.
4. Compare interpretations and investigate disagreement.
5. Determine whether the pattern is desirable, problematic, or context-dependent.
6. Generate a candidate patch targeting specific parameters.
7. Evaluate the patch against baseline and control conditions.
8. Submit it for governance/approval.
9. Apply it to the active configuration with a version record.
10. Observe subsequent behavior to determine whether the intended effect occurred.

The essential proposition:

**Modify the persistent mechanisms governing emotional expression instead of repeatedly instructing the model to imitate a different emotional response.**

### 4.3 Logical data entities

These are conceptual entities, not an approved physical schema. Names and normalization should be decided during detailed design.

- **Emotional state:** Current computational affective condition, including emotion classification, intensity, valence, arousal, context, duration, and decay.
- **Emotional interpretation:** Interpretation of state and context, including associated memories, patterns, and confidence.
- **Expression architecture:** Parameters mapping affective state and context to expression, such as intensity, tone, directness, cadence, conversational energy, and vocal expression.
- **Mirror observations:** Evidence, context, Strand A findings, Strand B findings, disagreements, and confidence.
- **Architectural patches:** Target layer, previous and proposed values, rationale, supporting evidence, evaluation, approval status, version, and rollback reference.
- **Patch outcomes:** Post-application observations and measured effects, including regressions or unintended consequences.

The database is the inspectable source of truth for the active external configuration and its history. It should not silently erase previous versions.

## 5. New research extension: model-internal representation steering

This is a newly added direction, inspired by the discussion of activation steering and representation engineering. It was not part of the original implementation scope and should be treated as a separate, advanced research layer.

### 5.1 Activation steering

Activation steering modifies intermediate model activations during inference, without necessarily changing the model's learned weights.

A simplified conceptual expression is:

`h'_l = h_l + αv`

Where:
- `h_l` is an activation at layer `l`.
- `v` is a candidate steering direction.
- `α` is steering strength.
- `h'_l` is the modified activation.

This is a conceptual illustration. Actual intervention methods, layer selection, token positions, normalization, and runtime hooks require model-specific research and validation.

### 5.2 Representation engineering

Representation engineering studies how information and behavior-related properties are encoded in model activations. Researchers may identify directions or features correlated with concepts or behavioral tendencies and test whether manipulating them changes model behavior.

Possible methods include:
- Contrastive activation collection.
- Linear probes and direction estimation.
- Activation addition or projection.
- Sparse autoencoders and feature analysis.
- Controlled intervention and causal evaluation.

A representation should not be assumed to be a clean, isolated “honesty,” “anger,” or “personality” neuron. Correlation, causal effect, context dependence, and side effects must be experimentally established.

### 5.3 Latent and output-distribution steering

Interventions can occur at different locations:
- Hidden-state activations.
- Attention or other internal computation.
- Logits before token sampling.
- Output token probability distributions.

These are distinct intervention points and should not be treated as interchangeable. Logit biasing and sampling changes are not the same as editing hidden representations.

### 5.4 How this extends the overwrite-patch theory

The external affective architecture and internal representation steering are complementary but distinct mechanisms:

**External affective architecture**
- Stored in the Voxis/Mirror database.
- Controls persistent emotional state and expression parameters.
- Can be inspected and versioned.
- Can operate with ordinary hosted model APIs, subject to integration contracts.

**Internal representation steering**
- Operates inside a model's inference computation.
- Requires compatible model/runtime access to internal activations or other intervention points.
- Is typically model-, layer-, and method-specific.
- Requires experimental profiles, compatibility metadata, and careful evaluation.

The database can serve as the control plane for both, but it does not itself provide access to hidden activations. A model API connection alone does not imply that activation-level intervention is possible.

### 5.5 Proposed representation patch records

If this research becomes feasible, the data model may need records for:
- Model family, exact model identifier, revision, and runtime.
- Intervention method and target layer/component.
- Vector or feature artifact reference and cryptographic/version identity.
- Training/collection dataset provenance and evaluation protocol.
- Steering strength, activation conditions, and normalization.
- Compatibility constraints.
- Baseline and intervention results.
- Known side effects and regression results.
- Approval, activation, deactivation, and rollback history.

Do not store large vector artifacts as unstructured database blobs by default. Store controlled artifact references and integrity metadata, with a deliberate storage strategy.

## 6. Combined architecture

The expanded conceptual flow is:

**Voxis interaction/runtime**
→ captures behavior and context  
→ **Mirror observation store**
→ **Strand A + Strand B**
→ compare interpretations and disagreements  
→ **candidate adaptation proposal**
→ **Council evaluation / governance**
→ **Forge controlled implementation**
→ updates one or both of:
1. External database-backed affective/expression configuration.
2. Model-specific internal steering profile, if the runtime supports it and the experiment is approved.
→ subsequent behavior is observed and evaluated.

Mirror should not silently modify its own active configuration. The system must preserve separation between observation, proposal, approval, and execution.

## 7. Experimental design

A useful initial comparison is a four-condition experiment:

| Condition | External affective patch | Internal steering |
|---|---|---|
| A — Baseline | Off | Off |
| B — External only | On | Off |
| C — Internal only | Off | On |
| D — Combined | On | On |

Measure:
- Behavioral consistency across repeated trials.
- Context sensitivity and appropriateness.
- Identity/personality differentiation.
- Response quality and task performance.
- Emotional-expression stability and recovery.
- Unintended behavioral changes.
- Safety and policy compliance.
- Persistence across sessions.
- Reproducibility across runs and model revisions.

Use controlled prompts, held-out contexts, baseline comparisons, and repeated trials. Do not infer success from a handful of anecdotes.

## 8. Council and Forge relationship

- **Mirror:** Observes, analyzes, compares, and proposes candidate changes.
- **Council of Echoes:** Evaluates evidence, disagreement, conflicts, risk, and whether a change should be accepted.
- **Forge:** Applies approved, bounded changes and records implementation outcomes.
- **Voxis runtime:** Supplies personality state, memory, emotional dynamics, and response execution.
- **Persistent records:** Preserve observations, patch history, provenance, and measured outcomes.

This preserves a governed loop: Mirror findings → Council evaluation → Forge implementation → Mirror re-evaluation.

## 9. Phased roadmap and resource gates

Mirror is a long-range research direction. It is not the immediate development priority and must not derail current Voxis, Merlin, or foundational platform work.

### Phase 0 — Preserve the concept and define research questions
**Status: Captured in this document.**

- Keep the dual-strand design.
- Keep the database-backed overwrite-patch theory.
- Record representation steering as a new advanced research extension.
- Define measurable hypotheses and terms before implementation.

### Phase 1 — Basic observational Mirror
**Potential low-resource starting point.**

- Use existing Voxis conversation and personality records as read-only evidence.
- Produce independent Strand A and Strand B analyses.
- Store observations and disagreements.
- Generate reports only; no automatic personality changes.
- Avoid model-internal activation access.
- Use existing available LLM providers and infrastructure where practical.

This is the recommended minimum viable research prototype if resources remain constrained.

### Phase 2 — Shadow-mode patch proposals
- Define a small, bounded set of external emotional-expression parameters.
- Generate candidate patches without applying them.
- Record previous/proposed values and supporting evidence.
- Compare candidate effects offline or in controlled replay.
- Require human approval for any activation.

### Phase 3 — Governed external affective adaptation
- Apply approved database-backed patches to a test personality.
- Version all changes.
- Add rollback and regression checks.
- Measure persistence and behavioral effects.
- Keep experimental adaptation isolated from stable production personas.

### Phase 4 — Representation-steering feasibility study
**Resource- and runtime-dependent; explicitly deferred.**

Before implementation, verify:
- Access to a suitable local/open-weight model.
- Hardware memory and compute requirements.
- A runtime exposing the necessary activations or intervention hooks.
- Ability to collect controlled activation datasets.
- Storage for model-specific steering artifacts.
- Evaluation harness and reproducibility.
- Engineering capacity to maintain model-specific integrations.

Start with one model and one narrowly defined behavioral hypothesis. Do not attempt universal steering across providers.

### Phase 5 — Combined external/internal adaptation experiments
- Run the four-condition experiment.
- Test whether the two mechanisms complement or interfere with each other.
- Evaluate regressions, context sensitivity, and generalization.
- Publish or preserve reproducible experiment records.

### Phase 6 — Broader research and controlled deployment
Only after repeatable evidence:
- Expand model and persona coverage.
- Formalize artifact and compatibility management.
- Improve automated evaluation.
- Consider limited, governed deployment.

## 10. Resource constraints and implementation posture

The user has explicitly raised concerns that current hardware and infrastructure may not be sufficient to host and execute the full research system.

Therefore:
- Do not assume activation steering can run on current hardware.
- Do not introduce expensive GPU infrastructure before a feasibility assessment.
- Do not require a large local model for the basic observational prototype.
- Reuse existing Voxis databases, logging, test infrastructure, and orchestration where appropriate.
- Keep representation-steering research isolated from the production conversational path.
- Treat model-internal steering as an optional advanced track, not a blocker for the original Mirror concept.

A small observational prototype can produce useful research evidence without solving activation steering first.

## 11. Risks and safeguards

- **Observer bias:** Strand B must have a controlled information boundary so it is not merely repeating Strand A's configuration.
- **Overfitting:** A pattern seen in a few interactions is insufficient evidence for a permanent patch.
- **State/trait confusion:** Temporary affect must not become a persistent trait without explicit evaluation.
- **Prompt dependence:** The system prompt remains necessary for foundational instructions and constraints; the goal is to reduce reliance on prompt accumulation for dynamic adaptation, not eliminate prompts.
- **Steering side effects:** Internal interventions may degrade unrelated capabilities or vary by context.
- **Model compatibility:** Steering artifacts should be tied to exact model/runtime versions.
- **Self-reinforcing loops:** Mirror must test whether a patch amplifies its own assumptions or creates unstable feedback.
- **Governance bypass:** No automatic unreviewed changes to protected configuration or safety constraints.
- **Scientific overclaiming:** Behavioral adaptation is measurable; subjective experience or consciousness is not established by this architecture.

## 12. Computational Affective Psychology foundation

The complementary research framework is recorded in `docs/mirror/COMPUTATIONAL_AFFECTIVE_PSYCHOLOGY_FOUNDATION.md`. It defines computational affect as a measurement-grounded research construct and separates direct internal measurements, computational proxies, behavioral observations, self-reports, and Voxis-managed affective overlays.

This framework sharpens the Mirror research questions:
- Can affect-associated internal measurements be obtained reproducibly for supported model/runtime versions?
- Do those measurements predict behavior beyond prompt, task, and sampling effects?
- How do internal measurements, self-reports, and blinded behavioral observations compare?
- Can constructive regulation improve defined outcomes without teaching concealment or causing regressions?

The framework is model-specific and evidence-led. Human psychological vocabulary is used as a provisional analytical analogy, not as proof of human-equivalent emotion or subjective experience. Strand A and Strand B must persist independent reports before comparison. The proposed snapshot affect-evidence manifest is subject to Stage 0 mapping.

Provider-internal instrumentation and representation steering remain optional advanced research. This addition does not authorize implementation, model steering, runtime changes, or production activation.

## 13. Decisions recorded

1. Mirror remains a long-term strategic research initiative.
2. The original dual-reflection architecture remains foundational.
3. The database-backed overwrite-patch theory is part of the intended architecture.
4. Activation steering and representation engineering are now recorded as a new advanced research layer.
5. This new layer was not in the original build plan and must be feasibility-assessed before implementation.
6. Current Voxis and Merlin work takes priority.
7. A basic read-only observational Mirror may be considered before advanced steering research.
8. No implementation of Mirror or representation steering is authorized by this planning document alone.
9. Any future implementation requires a separate scoped plan and explicit approval.

---

**Core thesis**

Instead of continually telling an AI how to behave, give it a persistent, inspectable representation of how it operates; allow independent reflective processes to study its behavior; and provide a governed mechanism to modify the architecture responsible for producing that behavior. Where technically feasible, investigate whether model-internal representation steering can complement those external adaptations.

The research question is whether this combination can produce more coherent, differentiated, context-sensitive, and reproducible behavioral adaptation than prompt-only approaches or either intervention mechanism independently.
