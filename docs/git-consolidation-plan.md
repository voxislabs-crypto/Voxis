# Voxis Git Consolidation Plan

**Audit source:** `docs/git-branch-audit.md`
**Purpose:** Safe, sequential, step-by-step integration plan. **This plan was NOT executed** during the audit.

## Stage 0 — Preconditions

1. Working tree clean (verified at audit time; untracked artifacts preserved).
2. Remote refs fetched (done during audit).
3. No destructive operations performed.

## Stage 1 — Already-integrated work (no action required)

| Source | Target | Reason | Method | Status |
|---|---|---|---|---|
| `origin/main` (`587bfe947`) | `fix/live-call-owned-audio-graph` (`b39f1cf52`) | Fully absorbed | Merge-base = origin/main tip; 0 commits on origin/main side | **Complete** |
| `origin/NeuronMap` | fix line | Ancestor | — | **Complete** |
| `origin/emotion-mood-align` | fix line | Ancestor | — | **Complete** |
| `origin/from-laptop` | fix line | Ancestor | — | **Complete** |
| Local feature twins (user-context-layers, response-length-strategy, codex/voxis-platform-evolution) | fix line | Ancestor | — | **Complete** |

## Stage 2 — Clean-main adoption/porting (pending)

| Step | Source | Target | Why valuable | Dependencies | Conflicts/Risks | Method | Validation | Rollback |
|---|---|---|---|---|---|---|---|---|
| 2.1 | `origin/clean-main` (`0cafcae75`) | integration branch | Default branch; newest tip; contains memory journal, hybrid persona engine, TTS/hybrid, Clerk auth, Neural Core, Vision HUD | Disjoint history (root `0af93b80b` vs `775694714`) | No shared ancestry; content-level duplication with current line | Cherry-pick / history-rewrite adoption / manual port | Full test suite + smoke | Preserve source branch |

## Stage 3 — Backup snapshot disposition (pending)

| Source | Target | Action | Rationale |
|---|---|---|---|
| `origin/backup/pre-arch-upgrade-2026-04-10` (`baffa2ab7`) | archive | Preserve; likely no code integration (pre-upgrade snapshot) | Backup/safety |

## Stage 4 — Neural-v2 visual WIP consolidation (pending)

| Step | Sources | Target | Why valuable | Conflicts/Risks | Method | Validation |
|---|---|---|---|---|---|---|
| 4.1 | `origin/feature/cyberpunk-ui-redesign`, `origin/pivot/new-approach-20260407`, `origin/rescue/do-neural-v2-20260408`, `pc-merge-wip-2026-06-17` | integration branch | Cinematic neural UI, cyberpunk visuals | Heavy frontend overlap; WIP branches | Sequential cherry-pick/merge with test gating |

## Stage 5 — Completion criteria

- Single canonical integration branch with all valuable work.
- No destructive operations performed during audit.

## Rollback / recovery considerations

- Backup snapshot branch preserved.
- No resets/rebases performed.
- Report generation created new docs files only.
