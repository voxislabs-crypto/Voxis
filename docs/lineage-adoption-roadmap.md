# Voxis Lineage Adoption Roadmap

**Audit source:** `docs/lineage-reconciliation.md`, `docs/lineage-feature-matrix.md`
**Purpose:** Phased roadmap for selective adoption of `origin/clean-main` capabilities into `fix/live-call-owned-audio-graph`.
**Status:** Analysis only — NOT executed.

## Phase 0 — Preserve and establish checkpoints

- Preserve both lineages (no branch deletion).
- Record current HEAD SHA: `b39f1cf52c86c4f8b540174ad3bda3f43d58fb2e`.
- Record clean-main tip: `0cafcae75db20ebb7f4c1086d445618993e26297`.
- Confirm working tree clean (untracked artifacts preserved).
- Back up untracked local artifacts if desired (not performed by audit).

## Phase 1 — Low-risk independent capabilities

### 1.1 Adopt AGENTS.md
- **Source:** `origin/clean-main:AGENTS.md`
- **Destination:** repo root `AGENTS.md`
- **Method:** Copy/adapt (review for repo-specific accuracy).
- **Validation:** None (documentation).
- **Risk:** Low.

### 1.2 Adopt Voxis Vision (core service + tests)
- **Source files:**
  - `origin/clean-main:backend/services/visionInputService.js`
  - `origin/clean-main:backend/tests/visionInputService.test.js`
- **Destination:** `backend/services/visionInputService.js`, `backend/tests/visionInputService.test.js`
- **Method:** Copy (files are new; no conflicts).
- **Validation:** Run `visionInputService.test.js`.
- **Risk:** Low.

### 1.3 Adopt VisionCapture + VisionHud components
- **Source files:**
  - `origin/clean-main:frontend/src/components/VisionCapture.jsx`
  - `origin/clean-main:frontend/src/components/VisionHud.jsx`
- **Destination:** `frontend/src/components/VisionCapture.jsx`, `frontend/src/components/VisionHud.jsx`
- **Method:** Copy (new files; no conflicts).
- **Validation:** Frontend build + manual camera test.
- **Risk:** Low.

## Phase 2 — Subsystem integrations

### 2.1 Port Vision integration into chatController.js
- **Source reference:** `origin/clean-main:backend/controllers/chatController.js` (vision sections)
- **Destination:** current `backend/controllers/chatController.js`
- **Required changes:**
  - Add imports: `buildVisionUserContent`, `validateVisionFrames`.
  - Add `visionFrames` validation in `chatHandler`.
  - Add `saveVisionCorrection` validation.
  - Inject "LIVE VISION CONTEXT" system prompt when `visionFrames.length > 0`.
  - Build multimodal user message via `buildVisionUserContent`.
  - Pass `visionFrames` to `generateReplyWithRecovery`.
  - Skip memory extraction when vision frames attached.
  - Set `visionFramesAttached` debug flag.
- **Method:** Port/adapt (NOT wholesale replacement — current chatController is more advanced).
- **Validation:** Backend tests + manual chat with vision frames.
- **Risk:** Medium (heavy file; careful merge required).

### 2.2 Port VisionCapture render into ChatWindow.jsx
- **Source reference:** `origin/clean-main:frontend/src/components/ChatWindow.jsx` (VisionCapture usage)
- **Destination:** current `frontend/src/components/ChatWindow.jsx`
- **Required changes:**
  - Add `visionFrames` state.
  - Import `VisionCapture`.
  - Render `<VisionCapture frames={visionFrames} onFramesChange={setVisionFrames} personaId={...} personaName={...} />` in appropriate location.
- **Method:** Port/adapt.
- **Validation:** Frontend build + manual UI test.
- **Risk:** Medium.

### 2.3 Adopt Voxis Vision Cyberpunk HUD.png (optional)
- **Source:** `origin/clean-main:Voxis Vision Cyberpunk HUD.png`
- **Destination:** repo root or `frontend/public/`.
- **Method:** Copy if UI references it.
- **Risk:** Low.

## Phase 3 — Architectural integrations

- None required beyond Phase 2 (Vision is self-contained).
- Evaluate whether `saveVisionCorrection` persistence should be implemented (currently gated but no DB path in clean-main). Defer unless product requirement.

## Phase 4 — Validation and cleanup

- Run backend tests (visionInputService + chatController).
- Run frontend build + manual Vision flow (camera, motion, frame capture, chat with frames, TTL expiry, persona switch cleanup).
- Verify no regression in chat without vision frames (empty default → no behavior change).
- Update docs if Vision adopted.
- Preserve both lineages; do not delete branches.

## Adjustments based on findings

- Clean-main is leaner (106 files vs 472); it is not a full alternative. Only Vision + AGENTS.md are genuinely adoptable.
- All other clean-main differences are older/leaner versions of current-line capabilities → reject wholesale adoption.
- History is disjoint → no cherry-pick; use copy/adapt.

## Rollback / recovery

- All changes are additive (new files + targeted edits); revert via git checkout of affected files if needed.
- No history rewrite, no branch deletion.
- Preserve source branch `origin/clean-main` indefinitely.
