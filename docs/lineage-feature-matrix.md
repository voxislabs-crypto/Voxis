# Voxis Lineage Feature Matrix

**Audit:** Dual-Lineage Reconciliation Analysis — `X:\Voxis`
**Current line:** `fix/live-call-owned-audio-graph` (`b39f1cf52`)
**Separate lineage:** `origin/clean-main` (`0cafcae75`)

## Feature-by-feature comparison

| Feature | Current-line status | Clean-main status | Functional equivalence | Dependencies | Adoption recommendation | Risk |
|---|---|---|---|---|---|---|
| Voxis Vision (camera/motion/frames/multimodal chat) | ABSENT | Present (VisionCapture, VisionHud, visionInputService, tests) | N/A (absent in current) | Browser getUserMedia, canvas, existing LLM multimodal | **ADOPT** (copy/adapt) | Medium |
| AGENTS.md project instructions | ABSENT | Present | N/A | None | **ADOPT** (copy/adapt) | Low |
| Voxis Vision Cyberpunk HUD.png asset | ABSENT | Present | N/A | None | Adopt if UI references it | Low |
| Personality/LLM platform core | Present (advanced) | Present (leaner) | Different implementations (current is superset) | Core backend | Reject clean-main version (regression) | Low |
| Mood/emotion engine | Present (advanced) | Present (leaner) | Different (current superset) | moodEngine, services | Reject clean-main version | Low |
| TTS / voice pipeline | Present (advanced) | Present (leaner) | Different (current superset) | ttsService, adapters | Reject clean-main version | Low |
| Memory system | Present (advanced) | Present (leaner) | Different (current superset) | memory models/services | Reject clean-main version | Low |
| Auth / Gatekeeper | Present (advanced) | Present (leaner) | Different (current superset) | requireAuth, gatekeeper | Reject clean-main version | Low |
| Neural UI | Present (advanced) | Present (leaner) | Different (current superset) | frontend components | Reject clean-main version | Low |
| Chat controller | Present (advanced) | Present (leaner) with Vision hooks | Different (clean-main adds Vision integration points) | chatController | Port Vision hooks only (not whole file) | Medium |
| ChatWindow UI | Present (advanced) | Present (leaner) with VisionCapture render | Different (clean-main adds VisionCapture render) | ChatWindow | Port VisionCapture render only | Medium |
| Vision correction saving (`saveVisionCorrection`) | ABSENT | Present (controller branch) | N/A | chatController, visionInputService | Adopt as part of Vision porting | Medium |
| Multimodal LLM content (`buildVisionUserContent`) | ABSENT | Present | N/A | LLM service image_url support | Adopt (verify LLM supports image_url) | Medium |
| Vision frame validation/bounds | ABSENT | Present (`validateVisionFrames`) | N/A | visionInputService | Adopt (with tests) | Low |

## Classification legend

- **PRESENT_IN_CURRENT** — capability exists in current line.
- **PRESENT_IN_CLEAN_MAIN** — capability exists only in clean-main.
- **PRESENT_IN_BOTH_DIFFERENT_IMPLEMENTATIONS** — both have it; implementations differ (current usually superset).
- **PARTIALLY_IMPLEMENTED** — incomplete in one line.
- **SUPERSEDED** — replaced by newer implementation.
- **EXPERIMENTAL** — WIP/experimental.
- **UNCERTAIN** — insufficient evidence.

## Summary

- Adoptable from clean-main: **Voxis Vision** (4 files + integration points) and **AGENTS.md**.
- Reject: clean-main's slimmer shared-file versions (regression risk).
- Defer: all other clean-main differences (none identified beyond Vision).
