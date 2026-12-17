# MIRROR — Executive Brief
## Giving AI Personas a Native Expressive Layer

### The Gap
LLMs contain causal representations of emotion — Anthropic proved steering a "desperation" vector shifts blackmail behavior from 0% to 72%. But no persona system owns these representations. A configured personality can enter an affective state, yet expresses it through the base model's generic priors, every session, from scratch. There is no mechanism for a personality to learn its own emotional voice and keep it.

### The Solution
Combine three pieces: emotion vectors (causal, proven), LARQL's graph decomposition of transformer weights (queryable, writable, reversible overlays on read-only base models), and Mirror — a dual-observer self-reflection loop that discovers how *this specific personality* expresses *this specific state*, then installs that discovery as a persistent patch.

### How It Works
1. **Discover** — Two reflective strands watch the personality with emotion systems live: one knows the architecture, one doesn't. Disagreements drive revision. Held-out scenarios and independent judges score outputs.
2. **Synthesize** — The Council converts findings into a database insert: affective state signature, expression characteristic, behavioral target.
3. **Install** — COMPOSE mode writes gate and down vectors across eight knowledge layers at calibrated strength (alpha 0.05–0.30). Base weights untouched. Edits live in a 10 KB reversible patch file.
4. **Govern** — REBALANCE keeps probabilities in a safe band; ON CONFLICT strategies prevent collisions; the model approves against a snapshot; held-out tests decide retention.
5. **Persist (optional)** — COMPILE bakes validated patches into standard safetensors or GGUF via MEMIT — loadable anywhere, no special runtime.

### Why It Matters
- Expression fires from structure, not prompt. No re-injection.
- Every patch is reversible, versioned, and auditable.
- The patch encodes the personality's own texture — not the base model's default.
- Tiered storage (COMPOSE for signature expressions, KNN for situational ones at 25K-edge scale), consolidation of redundant patterns, and eviction-with-provenance keep capacity bounded as the personality grows.

### The Honest Risks
Single-token targets per COMPOSE edge. Five to ten resident facts per layer before rebalancing. LARQL is one developer's project — strong verification artifacts, no peer review. Mirror's observer independence is partial. The model's own patch approval is a checkpoint, not evidence.

### The Ask
Fund the first controlled experiment: one affective state, one personality, full discovery-to-install loop, no-adaptation baseline, independent evaluation. Success = measurable, persistent, personality-specific expression without prompt dependency, zero degradation of unrelated capability.

This is not a claim that models feel. It is a claim that expression can be learned, stored, and retrieved as structure — and the infrastructure to do it now exists in documented, reproducible form.
