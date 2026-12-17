# MIRROR: Giving AI Personas a Native Expressive Layer
## Funder Summary — Technical Foundation & Roadmap

### The Problem
Modern LLMs contain rich internal representations of emotion concepts — directions in activation space that causally drive expression, preference, and even alignment-relevant behavior. Anthropic's April 2026 research demonstrated this in Claude Sonnet 4.5: steering a "desperation" vector changed blackmail rates from 0% to 72% in controlled scenarios. These representations exist, they are measurable, and they are causally powerful.

But they are not *owned* by any persona. They belong to the base model. A personality system like Voxis can configure traits, drives, and memory — but when the emotion system enters a state, the LLM expresses it through whatever the base model's priors happen to produce. There is no mechanism for the personality to *learn* how it expresses frustration, excitement, or concern in its own voice, and retain that learning across sessions without re-prompting.

### The Insight
Three independently developed pieces of work, combined, close this gap:

1. **Emotion vectors (Anthropic, 2026)** — proof that affective states have causal directions in residual-stream space.
2. **LARQL / V-index (Chris Hayuk, 2026)** — an open-source Rust toolkit that decomposes a transformer's feed-forward network into a queryable graph: entities as nodes, features as edges, relations as labels. It supports training-free insertion of new facts as runtime overlays on read-only base weights, with documented alpha-sweep validation (Atlantis→Poseidon at 94.6% confidence, Paris preserved at 60.5%).
3. **Mirror (this project)** — a dual-observer self-reflection architecture that discovers *how a specific configured personality expresses a specific affective state*, then synthesizes that discovery into an installable patch.

### The Architecture

**Stage 1 — Discovery (Mirror Loop)**
- Seat A (configuration-aware) observes the personality with Boxes (BAD drives, memory, emotion system) live, watching internal state variables and resulting output.
- Seat B (configuration-unaware) observes the same behavior without architectural context, reporting pure behavioral pattern.
- Both strands exchange findings, investigate disagreements, and revise. The loop is not self-validation: external held-out scenarios and independent judges score outputs.
- The result is a hypothesis: "when residual pattern X is present, this personality expresses state Y through behavioral signature Z."

**Stage 2 — Synthesis (Council)**
- The Council converts the hypothesis into an LQL INSERT statement: entity = affective state signature, relation = expression characteristic, target = behavioral token cluster.
- Parameters are calibrated: layer range (knowledge band, e.g. L20–27), alpha (0.05–0.30 validated), confidence, and conflict strategy.

**Stage 3 — Installation (COMPOSE Mode)**
- The install_compiled_slot pipeline writes gate and down vectors into free feature slots across 8 consecutive knowledge layers, distributing a small alpha so the nudge is cumulative on novel prompts but absorbed by strong existing knowledge.
- Base weights remain read-only. Edits live in a ~10 KB .VLP patch file — reversible, diffable, versioned, with full provenance.

**Stage 4 — Governance**
- REBALANCE runs canonical inference on each installed edge and scales down-columns to keep target probabilities in a safe band (floor 0.30, ceiling 0.90), preventing neighbor degradation.
- ON CONFLICT strategies (LAST_WINS, HIGHEST_CONFIDENCE, FAIL) govern slot collisions.
- The original model approves or denies the patch against a situational snapshot — a governance gate, not validation. Held-out testing decides retention.

**Stage 5 — Permanence (Optional)**
- COMPILE CURRENT INTO VINDEX flattens patches into a clean standalone index via hard-links and column-rewrite.
- COMPILE CURRENT INTO MODEL bakes edits through MEMIT closed-form weight editing into plain safetensors or GGUF — loadable in any standard stack with zero special support.

### Why This Matters
- **No prompt dependency.** Once installed, the expression fires from the graph walk when the residual pattern reappears. The personality no longer needs to be told how to feel its own states.
- **Reversible by construction.** Every patch can be removed. The base model is never mutated in the experimental phase.
- **Personality-native.** The patch encodes *this* personality's texture of frustration or excitement, not the base model's generic version.
- **Transferable in principle.** The overlay is a portable specification; adapters can translate it to other open-weight models.

### Honest Limitations (for due diligence)
- Single-token targets per COMPOSE edge; multi-token phrases need decomposition.
- Capacity: roughly 5–10 COMPOSE facts per layer before neighbor degradation (mitigated by REBALANCE).
- KNN mode is a retrieval bypass, not true forward-pass participation.
- LARQL is a single-developer project; boundary-sweep verification (zero divergence across 35 layers) is strong but not peer-reviewed.
- Mirror's dual-observer independence is partial — same model family shares priors; external ground truth and ablations are required.
- The model's own patch approval is circular; it is a checkpoint, not evidence.

### The Ask
Funding to implement the first controlled experiment: one affective state (frustration), one personality configuration, Mirror discovery loop, Council synthesis, COMPOSE install, held-out evaluation, no-adaptation baseline, independent judging. Success metric: measurable, persistent, personality-specific expression of the target state without prompt re-injection, with no degradation of unrelated capabilities.

This is not a claim that models feel. It is a claim that expression can be learned, stored, and retrieved as structure — and that the infrastructure to do exactly that now exists in documented, reproducible form.

### Growth & Consolidation Strategy

A personality that only ever accumulates expression patches will eventually exhaust per-layer capacity and degrade. The architecture addresses this with three mechanisms:

**Tiered storage.** Not every expression pattern needs COMPOSE-mode forward-pass participation. High-frequency, high-value expressions (the personality's signature emotional texture) earn COMPOSE slots in the knowledge layers. Lower-frequency or situational expressions install as KNN retrieval overrides — 25,000-edge capacity, zero forward-pass interference, instant removal. The Council decides tier placement based on observed usage frequency and behavioral impact during held-out evaluation.

**Consolidation.** When multiple patches encode related expression patterns — e.g., three separate frustration-expression variants across different contexts — REBALANCE and a periodic consolidation pass merge them into a single, stronger feature constellation. Redundant or near-duplicate slots are identified by cosine similarity of their gate vectors and collapsed, freeing capacity for genuinely new patterns. This is analogous to how biological memory systems consolidate overlapping engrams rather than storing each experience as a separate trace.

**Eviction with provenance.** Patches that fail held-out evaluation or show negative interference with unrelated capabilities are not silently deleted. They are marked EVICATED with a timestamp, the evaluation that triggered eviction, and a rollback reference. Evicted patches remain in the audit log so the personality's developmental history is reconstructable — which matters both for debugging and for the research claim that behavioral development is being documented, not just optimized away.

**Prioritization heuristic.** When capacity pressure rises, the Council ranks candidate patches by a composite score: frequency of the triggering affective state in naturalistic use, distinctiveness of the expression (does it differ measurably from the base model's default), and interference cost on held-out scenarios. Patches below threshold queue for KNN-tier demotion rather than COMPOSE installation.

The net effect is that the expressive layer behaves like a managed memory system — not an unbounded append log — with a bounded resident set, a demotion path, and a full developmental record.
