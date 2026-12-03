# Voxis Dual-Lineage Reconciliation Analysis

**Date:** 2026-11-30 (audit-only; no code changes performed)
**Current integration line:** `fix/live-call-owned-audio-graph` (`b39f1cf52`)
**Separate lineage:** `origin/clean-main` (`0cafcae75`)
**Prerequisite:** `docs/git-branch-audit.md`, `docs/git-branch-matrix.md`, `docs/git-consolidation-plan.md`, `docs/git-branch-audit-data.json`

---

## 1. Executive Summary

`origin/clean-main` is **not** a parallel full platform. It is a leaner lineage (106 tracked files vs 472 in the current line) whose primary unique contribution is the **Voxis Vision** subsystem: browser camera motion detection, JPEG frame capture, validation, and multimodal LLM chat integration, plus the Vision HUD UI and a project `AGENTS.md` instructions file.

The current line (`fix/live-call-owned-audio-graph`) is the functional superset: it contains essentially everything in `origin/clean-main`'s shared files (in more advanced form) plus a large additional surface (councils, memory lifecycle, drive chat, dual-regulator, fish/sopro adapters, voice pipeline, etc.). The only clean-main capability absent from the current line is **Voxis Vision**.

**Recommendation:** Do not merge the lineages. Selectively adopt Voxis Vision by copying the four unique files and porting the vision integration points into the current line's `chatController.js` and `ChatWindow.jsx`. Preserve `AGENTS.md` (copy/adapt). Reject adopting clean-main's slimmer shared-file versions (they would regress current functionality). Defer the remaining `M` (modified) file differences.

---

## 2. Baseline — Current Integration Line (`fix/live-call-owned-audio-graph`)

- **Tip:** `b39f1cf52c86c4f8b540174ad3bda3f43d58fb2e` (2026-11-30, "Commit pending live-call, voice pipeline, and memory council work")
- **Tracked files:** 472
- **Root:** `775694714 Initial commit` ("Voxis stateful LLM engine")
- **History size:** 397 commits
- **Major subsystems present:** backend controllers (chat, cognition, council, internal chat/context, loop, memory, performance, personality, preferences, prosody, settings, sfx, source inspector, stt, tts, user, voice clone/sample/turn), services (brain observer, cadence regulator, chat presentation, cognition loop, cognitive council, context block/packager, council, drive chat/reader, dual-regulator, emotion memory drift/spectrum, EPF parser, expression sampler, fish audio, guide voice, hybrid personality, influence notes, kokoro shaper, livekit, LLM, loop cache, memory candidate/conflict/council/evidence/lifecycle/rubric, mode response, mood engine/voice, neural handshake, open voice, persona extraction/from Voxis, personality memory write, piper worker, policy, preference learning, preferences, prosody compiler/extraction, provider discovery, refinement suggestion, research, residual continuity, response strategy, round write queue, RVC, seat map, sfx cache, singing engine, sopro adapter/worker, source inspector, speech director/profiles/segmenter, spoken shift, state flaw, STT, theory of mind, trace compiler, TTS, turn mood, user adaptation/affect/context, utterance plan, VAD prosody, voice audio store/clone/profile sanitizer/segmentation/turn stream, voxis service, web search), gatekeeper (authorization, CORS), models (chat, memory, mood, personality, preferences, settings, user, user context, voice clone), routes, scripts, middleware, tests (extensive), frontend (App, components, voice/live-call, utils), docs, deploy, concepts, shared, ecosystem config.
- **Tests:** Large suite under `backend/tests/` and `frontend/src/**/__tests__/`.
- **Build:** `package.json` (root + backend + frontend workspaces), `frontend/vite.config.js`, `ecosystem.config.cjs`, deploy scripts.

## 3. Baseline — Separate Lineage (`origin/clean-main`)

- **Tip:** `0cafcae75db20ebb7f4c1086d445618993e26297` (2026-12-01, "feat: add motion-gated Voxis Vision HUD")
- **Tracked files:** 106
- **Root:** `0af93b80b Initial commit`
- **History size:** 57 commits
- **Major subsystems present:** A leaner version of the same platform (backend controllers/services/models/routes/middleware, frontend components, tests, docs) plus the **Voxis Vision** subsystem and `AGENTS.md`. Root cause of leanness: most of the current line's extended services/tests/docs are absent.
- **Dependencies:** similar core (Node/Express backend, React/Vite frontend); `AGENTS.md` documents project instructions.
- **Tests:** `backend/tests/visionInputService.test.js` plus a subset of shared tests.

## 4. Structural Comparison

### 4.1 Files unique to `origin/clean-main` (A in diff `HEAD..origin/clean-main`)

| File | Purpose |
|---|---|
| `AGENTS.md` | Project instructions for coding agents |
| `Voxis Vision Cyberpunk HUD.png` | Vision HUD image asset |
| `backend/services/visionInputService.js` | Vision frame validation + multimodal chat content builder |
| `backend/tests/visionInputService.test.js` | Unit tests for visionInputService |
| `frontend/src/components/VisionCapture.jsx` | Camera lifecycle, motion detection, frame capture |
| `frontend/src/components/VisionHud.jsx` | Vision HUD UI (draggable, resizable, portal-based) |

### 4.2 Files unique to current line (`D` in diff — present in HEAD, absent in clean-main)

The entire extended platform surface: `backend/services/` (cognitiveCouncil, driveChat/Reader, dualRegulator*, elevenLabsDedupe, fishAudioAdapter, guideVoice, influenceNotes, memoryCandidateSelection/Council/Evidence/LifecycleManager/Rubric, soproAdapter/sopro_worker, speechSegmenter, voiceTurnStream, etc.), `backend/controllers/` (cognition, council, internal chat/context, loop, performance, preferences, prosody, sfx, source inspector, stt, voice clone/sample/turn), `backend/routes/`, `backend/scripts/`, `backend/gatekeeper/`, `backend/models/` (mood, preferences, userContext, voiceClone), frontend components (BrainTab, CognitionLoopSettings, CompanionAliasSettings, ControlTree, ConversationalBuilder, DriveReadList, ExpressionSamplingSettings, MoodRuntimeSettings, PerformancePlayer, PersonaBrowser/Card3D/DetailView/Editor, ProfaneFilterSettings, QuickPersonalityCreator, VoiceCloneTab, VoiceSampleSelector, VoxisTab, VoxisThinking, neuralCore/*, ui/*, contexts, state, mocks, styles, utils), `frontend/src/voice/live-call/*`, `docs/*`, `deploy/*`, `concepts/*`, `shared/*`, plus many tests.

### 4.3 Files present in both with different content (`M` in diff)

Shared files exist in both but clean-main versions are slimmer/older. Notable `M` files with large deltas: `backend/controllers/chatController.js` (1691 +----), `backend/services/ttsService.js` (3305 +---------), `frontend/src/components/ChatWindow.jsx` (6592 ++------------------), `frontend/src/components/VoiceLab.jsx` (4105 ++----------), `frontend/src/components/PersonalityForm.jsx` (1370 +---), `frontend/src/App.jsx` (2258 +------), `backend/services/moodEngine.js` (1471 +----), `backend/services/llmService.js` (1286 +---), `frontend/src/components/NeuralCore.jsx` (1450 +----), `frontend/vite.config.js` (174 +--), `package-lock.json` (4724 +++-----------), `README.md` (1367 ++--), `backend/.env.example` (58 +-), `backend/middleware/requireAuth.js` (173 +-), `backend/models/*`, `backend/routes/*`, `backend/server.js` (220 +-), `backend/services/hybridPersonalityService.js`, `modeResponseService.js`, `policyService.js`, `providerDiscoveryService.js`, `researchService.js`, `ttsService.js`, `userMemoryService.js`, `backend/tests/hybridPersonalityService.test.js`, `llmService.test.js`, `modeResponseService.test.js`, `settingsController.test.js`, `ttsService.test.js`, `deploy/install-piper.sh`, `deploy/nginx-merlin.template.conf`, `deploy/setup-ubuntu.sh`, `deploy/update-app.sh`, `frontend/.env.example`, `frontend/index.html`, `frontend/package.json`, `frontend/src/components/AvatarCore.jsx`, `MemoryJournal.jsx`, `PersonalityList.jsx`, `frontend/src/components/neuralCore/NeuralCoreForceGraphStub.jsx`, `neuralCoreModel.js`, `frontend/src/hooks/useAuthFetch.js`, `frontend/src/lib/mapToVoxisPersonality.js`, `frontend/src/main.jsx`, `backend/package.json`, `NEXT_STEPS.md`, `.gitignore`.

**Implication:** adopting clean-main's shared files wholesale would **regress** the current line. The correct approach is to port only the Vision-related additions into current-line files.

### 4.4 Major architectural changes in clean-main
- Adds a **Voxis Vision** pipeline: camera → motion detection → JPEG frame capture → validation → multimodal LLM content (`buildVisionUserContent`) → vision context system prompt → memory-extraction skip for vision turns → `visionFramesAttached` debug flag.
- Adds `AGENTS.md` project instructions.
- Adds a Vision HUD UI (draggable/resizable portal-based overlay with motion state, frame retention TTL, event log).

### 4.5 New modules in clean-main
- `backend/services/visionInputService.js` (`validateVisionFrames`, `buildVisionUserContent`)
- `backend/tests/visionInputService.test.js`
- `frontend/src/components/VisionCapture.jsx`
- `frontend/src/components/VisionHud.jsx`
- `AGENTS.md`

### 4.6 Removed modules in clean-main (relative to current)
Essentially the entire extended platform surface listed in 4.2 (councils, drive, dual-regulator, memory lifecycle, voice pipeline, etc.) — these are absent from clean-main, not removed from it.

### 4.7 Dependencies / configuration differences
- `backend/.env.example`: 58-line delta (clean-main variant differs).
- `frontend/.env.example`: 8-line delta.
- `package.json` / `package-lock.json`: deltas (lockfile 4724 lines).
- `frontend/vite.config.js`: 174-line delta.
- `deploy/*`: install-piper, nginx template, setup-ubuntu, update-app deltas.
- No new npm dependencies identified for Vision (uses browser APIs + existing Express/React).

### 4.8 API differences
- `chatController.js` in clean-main accepts `req.body.visionFrames` and `req.body.saveVisionCorrection`; validates frames; builds multimodal user content; injects a "LIVE VISION CONTEXT" system prompt; skips memory extraction when vision frames attached; sets `visionFramesAttached` debug flag.
- Current line's `chatController.js` has **no** vision handling (grep confirmed zero references).

### 4.9 Persistence / DB differences
- No new DB tables/columns introduced by Vision in clean-main (vision frames are ephemeral, passed in request body). Vision correction saving (`saveVisionCorrection`) is gated but its persistence path is not present in clean-main beyond the controller branch. No DB migration required for adoption.

### 4.10 UI differences
- `ChatWindow.jsx` in clean-main renders `<VisionCapture frames={visionFrames} onFramesChange={setVisionFrames} personaId={...} personaName={...} />` between the persona header and the voice panel.
- Current `ChatWindow.jsx` has no VisionCapture integration.

---

## 5. Feature Reconciliation

### 5.1 Voxis Vision (the adoptable capability)

**Clean-main implementation:**
- `VisionCapture.jsx`: webcam via `getUserMedia`; local motion detection (64×48 luma diff, threshold 0.035, 2 consecutive frames); frame capture at 1 fps into JPEG data URLs (max 3 frames, 450 KB each, 1 MB total, 45 s TTL); motion-hold window 2.5 s; auto-clear on persona change; cleanup on unmount; camera disconnect handling.
- `VisionHud.jsx`: draggable/resizable portal-based HUD overlay with camera state, error, retained frames, event log, persona name.
- `visionInputService.js`: `validateVisionFrames` (JPEG data URL validation, bounds) and `buildVisionUserContent` (text + image_url parts).
- `chatController.js`: validates `visionFrames`, injects "LIVE VISION CONTEXT" system prompt, builds multimodal user message, skips memory extraction when vision attached, sets debug flag; supports `saveVisionCorrection` (≤500 chars, requires a frame).

**Current line:** entirely absent (grep confirmed zero references).

**Classification:** `PRESENT_IN_CLEAN_MAIN` (absent in current). **Adoption recommendation: ADOPT** (copy/adapt).

### 5.2 Other shared subsystems

| Subsystem | Current line | Clean-main | Equivalence | Notes |
|---|---|---|---|---|
| Personality/LLM platform core | Present (advanced) | Present (leaner) | `PRESENT_IN_BOTH_DIFFERENT_IMPLEMENTATIONS` | Clean-main is older/slimmer; current is superset |
| Mood/emotion engine | Present (advanced) | Present (leaner) | Different implementations | Current has moodEngine + moodVoice + emotionMemoryDrift + emotionSpectrum |
| TTS / voice | Present (advanced) | Present (leaner) | Different implementations | Current has TTS service, voice turn stream, speech segmenter, piper/kokoro, fish/sopro adapters |
| Memory system | Present (advanced) | Present (leaner) | Different implementations | Current has memory lifecycle, council, evidence, rubric, candidate selection |
| Auth/Gatekeeper | Present (advanced) | Present (leaner) | Different implementations | Current has gatekeeper authorization + CORS policy + requireAuth/requireInternalAuth/requireSourceInspectorAuth |
| Neural UI | Present (advanced) | Present (leaner) | Different implementations | Current has NeuralCore, NeuralSceneV2, etc.; clean-main has cinematic neural-v2 variants |
| AGENTS.md | Absent | Present | `PRESENT_IN_CLEAN_MAIN` | Adopt (copy/adapt) |
| Voxis Vision | Absent | Present | `PRESENT_IN_CLEAN_MAIN` | Adopt |

### 5.3 Functional equivalence assessment

For the shared subsystems, the current line is the superset (more services, tests, docs). Clean-main's versions are older/leaner. No clean-main capability beyond Vision and AGENTS.md is absent from the current line.

---

## 6. Dependency and Compatibility Analysis

### 6.1 Voxis Vision adoption

| Aspect | Detail |
|---|---|
| Required files (source) | `backend/services/visionInputService.js`, `backend/tests/visionInputService.test.js`, `frontend/src/components/VisionCapture.jsx`, `frontend/src/components/VisionHud.jsx` |
| Required integrations (destination) | `backend/controllers/chatController.js` (import + validate + build content + system prompt + memory skip + debug flag + saveVisionCorrection), `frontend/src/components/ChatWindow.jsx` (import + render `<VisionCapture>` with state) |
| Required dependencies | None new (browser `getUserMedia`, canvas; existing Express/React). Multimodal LLM must support `image_url` content parts (already used by current LLM service presumably). |
| Backend dependencies | `validateVisionFrames`, `buildVisionUserContent` from visionInputService |
| Frontend dependencies | `VisionCapture`, `VisionHud` components; `visionFrames` state in ChatWindow |
| Data structures | `visionFrames`: array of `{ dataUrl, capturedAt }` (frontend) → validated to string array of JPEG data URLs (backend). |
| DB implications | None (ephemeral frames; `saveVisionCorrection` gated but persistence not required for adoption). |
| Compatibility with current architecture | High — Vision is self-contained (service + 2 components) and integrates via existing chat controller and ChatWindow. |
| Potential conflicts | `chatController.js` is heavily modified in current line; porting Vision points requires careful merge (not wholesale replacement). `ChatWindow.jsx` is also heavily modified; render insertion point must be chosen carefully. |
| Isolation | Vision can be isolated behind a feature flag or optional prop; `visionFrames` defaults to empty → no behavior change when absent. |

### 6.2 AGENTS.md adoption

- **Required files:** `AGENTS.md` (copy/adapt).
- **Dependencies:** none.
- **Compatibility:** high (documentation only).
- **Risk:** low.

### 6.3 Clean-main shared-file differences

- **Classification:** `PRESENT_IN_BOTH_DIFFERENT_IMPLEMENTATIONS` (clean-main versions are older/leaner).
- **Adoption:** Reject wholesale adoption; current line is superset. Selective porting of any genuinely newer clean-main-only code (none identified beyond Vision) is not warranted.

---

## 7. Migration Strategy (Selective Adoption)

### 7.1 Adopt (copy/adapt)
1. **Voxis Vision** — copy the 4 unique files; port integration points into current `chatController.js` and `ChatWindow.jsx`. Method: copy/adapt (not cherry-pick, since histories are disjoint). Validate with `visionInputService.test.js` and manual camera/motion/frame tests.
2. **AGENTS.md** — copy/adapt into repo root.

### 7.2 Reimplement
- None required (Vision is self-contained and copyable).

### 7.3 Extract into standalone module
- `visionInputService.js` is already a standalone service module; keep as-is.

### 7.4 Cherry-pick equivalent commits
- Not applicable (disjoint histories). Do not attempt.

### 7.5 Reject / defer
- Adopting clean-main's shared-file versions wholesale (would regress current functionality).
- Adopting `origin/clean-main` as canonical (it is leaner and lacks most current-line capabilities).

---

## 8. Risk Analysis

- **Risk of Vision adoption:** medium (integration into heavily-modified `chatController.js` and `ChatWindow.jsx`); mitigated by isolation (empty default → no behavior change) and existing test.
- **Risk of ignoring clean-main:** low for Vision (adoptable), low for shared files (current is superset).
- **Risk of history rewrite:** high (not recommended; avoid).

---

## 9. Recommended Adoption Strategy

1. Preserve both lineages (no deletion).
2. Adopt Voxis Vision via copy/adapt + integration porting.
3. Adopt AGENTS.md.
4. Defer all other clean-main differences.
5. Validate with tests + manual Vision flow.

---

## 10. Verification

- No merge/rebase/cherry-pick/reset/stash/delete/modify performed.
- Reports written only to `docs/`.
- All findings based on actual file contents (`git show`, `git diff`, `git grep`).

---

*End of reconciliation document.*
