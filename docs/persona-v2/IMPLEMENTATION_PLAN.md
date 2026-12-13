# Persona Creation V2 — Implementation Plan

Status: Phase 0 baseline audit complete; V2 contract discovery in progress. Response-focus editor wired and controller coverage added. Canonical contract draft: `PERSONA_SPEC_CONTRACT.md`.
Scope: Voxis persona creation, persistence, hydration/editing, and runtime assembly.
Reference fixture: Hypatia (database personality ID 910436). Hypatia is a test-only persona and is not the production target; preserve it as a disposable validation fixture until V2 is accepted.

## Objective

Make the character sheet a reliable, explicit contract from UI input through API validation, database persistence, edit/reload, and runtime assembly. Every authored specification must either:
1. persist in a typed field and be available to runtime behavior, or
2. be explicitly marked as authoring-only metadata, or
3. be surfaced as missing/unsupported before save.

No silent fallback to generic defaults for fields the creator believes they configured.

## Phase 0 — Baseline audit (complete)

### Confirmed pipeline
- Creation UI: `frontend/src/components/PersonalityForm.jsx`.
- Alternative quick creator: `frontend/src/components/QuickPersonalityCreator.jsx`.
- API create/update handlers: `backend/controllers/personalityController.js`.
- Database mapping and normalization: `backend/models/personalityModel.js`.
- Persona editing/hydration: `frontend/src/components/PersonaEditor.jsx` and `PersonalityForm.jsx`.
- Runtime prompt generation: `generateSystemPrompt()` in `personalityController.js`, with further persona assembly in runtime services.

### Findings from Hypatia (ID 910436)
- Identity, five traits, two quirks, four behavior rules, three core values, speech style, mood, Big Five values, mood baseline, expression style, and vocal/SFX configuration were persisted.
- Goals are empty.
- At the time of the original Hypatia fixture audit, response-focus contained Balanced and Truth lenses, apparently derived/default rather than creator-authored. Since then, PersonalityForm gained a response-focus editor and create/update payload mapping; current authorship and round-trip behavior still require verification.
- Prosody template and voice sample analysis are empty. Prosody extraction is a separate post-save action and only runs when a prosody source URL is supplied.
- Voice settings are mostly provider defaults; no selected sample, voice label, or confidence score exists.
- Research summary, source URLs, and research sources are empty.
- Alignment is disabled.
- State-flaw entries exist but are all disabled. Nonzero configured levels on disabled entries are dormant configuration, not active behavior.
- Big Five values are close to neutral defaults; they do not represent a deeply calibrated profile.

### Phase 1 progress (2026-12-12)
- PersonalityForm.jsx now hydrates responseFocusProfile from an existing persona and submits it on create/update.
- Added a first-class response-focus editor for default lens, up to eight lens definitions, priorities, emotion/intent/topic triggers, style hints, anti-patterns, weight, and cooldown.
- Empty lens collections retain the backend's existing derived-default behavior.
- Added controller tests for authored response-focus persistence on create and update.
- Frontend production build passes; personalityController.test.js passes (15 tests).
- Browser-level edit/reload testing and direct database round-trip validation remain outstanding.
- Contract discovery document created at `PERSONA_SPEC_CONTRACT.md`: confirmed the live 46-column SQL schema, create/update mappings, PersonaEditor payload strategy, and the broader runtime prompt-package path.
- Corrected confirmed numeric fidelity defects: form payload parsing preserves valid zeroes; API mood-sensitivity parsing now clamps explicit zero to its documented minimum (0.1) instead of replacing it with 1.0; SQL row hydration now preserves an explicit zero interruption rate instead of restoring 0.3.
- Added controller regression coverage, a pure normalization test, and an isolated temporary-SQLite create → reload → update → reload test. Targeted persona tests pass (19/19); full backend suite passes; frontend production build passes.
- Remaining: complete the field-by-field contract matrix, resolve explicit-empty versus derived response-focus semantics, and add frontend/browser-level form/editor hydration tests.

### Remaining structural gaps after response-focus wiring
- The response-focus editor and create/update payload mapping are now implemented; browser-level hydration and database round-trip verification remain outstanding.
- The standard form sends goals, values, behavior rules, Big Five, mood, expression, state flaws, vocal mannerisms, and voice settings.
- The primary `buildPersonaPromptPackage()` path directly includes more of the structured specification than the original baseline suggested: identity, traits, quirks, behavior rules, speech style, notable phrases, SFX/mannerism instructions, state-flaw status, research summary, mood, Big Five, alignment, expression style, values, goals, and the selected response-focus lens. It also selects an active goal and response lens dynamically.
- Several fields are delivered through specialized runtime services rather than the base text prompt: mood sensitivity/baseline, singing profile and emotion drift, voice profile/gender, prosody template and voice-sample analysis, and clone metadata.
- Initial runtime tracing also found path-specific ownership: `llmConfig` is confirmed in Council of Echoes, not yet in ordinary chat provider routing. `avatarImageUrl` and `voiceTags` remain unresolved pending frontend/voice UI tracing. `systemPrompt` is not part of the primary prompt package's destructured inputs and needs separate path analysis.
- Prompt-budget caps and final truncation mean field inclusion in source code does not guarantee complete delivery on every turn; per-turn delivery visibility is a remaining acceptance concern.
- The quick creator is a separate, intentionally thinner creation path and does not populate the full character-sheet contract.
- Agreed Persona V2 architecture is now recorded in the contract: schema parity for `CREATE_PERSONA` / `MODIFY_PERSONA`, isolated persistent construction workspaces, conversationally intelligent specification management, explicit provenance, proposal/approval/apply separation, and rollback-safe revision handling.
- Read-only inspection reconfirmed the live 46-column `personalities` schema and added a physical type/nullability/default inventory. This remains a storage baseline, not a completed logical schema registry.
- Runtime assembly audit now distinguishes the persona prompt package from standard-chat and internal/voice message assembly and provider normalization.
- Newly identified model hydration gaps: general `getPersonalityById()` / `getAllPersonalities()` projections omit `voiceTags` and clone metadata columns. Generic `updatePersonality()` also excludes subsystem-owned prosody, voice-sample, clone, and voice-tag fields. These require explicit owner-aware read/write routing before schema parity can be claimed.
- No workspace tables, migrations, application code, or production persona rows have been changed for the new workspace design. The workspace envelope and lifecycle remain design specifications, not implemented functionality.

## Phase 1 — Contract and lossless round-trip
1. Define a versioned persona specification contract with required, optional, and runtime-only fields.
2. Add explicit creator controls for response-focus lenses (default lens, priorities, triggers, style hints, anti-patterns, weight, cooldown).
3. Ensure form hydration and submit preserve that profile losslessly.
4. Add visible completeness indicators for goals, research grounding, voice identity/prosody, behavioral rules, and state configuration; distinguish intentionally blank from accidentally omitted.
5. Add API validation and normalization tests for every structured field.
6. Add create → database → GET → edit-form → PUT → GET round-trip tests to detect dropped or defaulted fields.

## Phase 2 — Runtime integration
1. Audit which structured fields actually influence runtime prompt construction and response selection.
2. Explicitly integrate core values, goals, behavior rules, response-focus lenses, Big Five, mood baseline, expression/cadence, and enabled state flaws where appropriate.
3. Define precedence and conflict resolution (e.g. accuracy vs accessibility, rigor vs consensus, speed vs correctness).
4. Keep disabled state flaws inert; do not infer activation from a nonzero dormant level.
5. Add runtime assembly tests proving each configured field has the intended effect and that absent fields do not fabricate traits.

## Phase 3 — Voice and expression fidelity
1. Separate voice identity selection from provider defaults.
2. Preserve selected sample metadata and confidence.
3. Treat prosody extraction as an explicit optional workflow with visible success/failure state.
4. Round-trip vocal mannerisms and SFX controls without resetting unrelated voice configuration.
5. Test voice configuration independently from text persona behavior.

## Phase 4 — Validation and release gate
1. Run backend unit/integration tests for create, update, normalization, prompt assembly, and ownership.
2. Run frontend tests for field hydration, editing, validation, and save/reload.
3. Build the frontend and backend.
4. Browser QA with a disposable fixture: create, inspect DB, reload, edit one field in each subsystem, save, and verify no unrelated fields change.
5. Do not promote V2 until the round-trip and runtime gates pass.

## Non-goals / safety rails
- Do not silently fill missing character-sheet values with invented personality details.
- Do not activate state flaws or alignment settings merely to make the profile look complete.
- Do not treat Big Five or the five Voxis influence indices as validated psychological measurements; they are configuration/heuristic controls.
- Do not modify or delete Hypatia as part of the initial pipeline work. It is a disposable test fixture the user intends to remove after V2 is proven.
- Keep the legacy quick creator available until its migration or deprecation is explicitly decided.

## Agreed V2 operating model

- `CREATE_PERSONA` and `MODIFY_PERSONA` are the two primary operations.
- Both operate on one canonical persona specification schema; there is no reduced creation-only or modification-only field model.
- V2 owns a persistent, isolated construction workspace for drafts, reflection, intent/source notes, unresolved questions, proposed revisions, validation, and cross-session continuity.
- The workspace is used during creation and explicit later specification editing. It is not ordinary runtime memory and does not grant personas unrestricted access to construction data.
- V2 accepts natural-language desired outcomes, inspects the current specification, maps intent to affected fields, explains proposed changes and preserved fields conversationally, clarifies ambiguity, and applies only appropriately authorized revisions.
- Full schema visibility is required. Validation enforces types, ranges, consistency, field ownership, and safe persistence; it is not a hard-coded restriction to a small subset of fields.
- Current canonical data remains untouched while a proposed revision is being prepared. Application must be validated, atomic/rollback-safe, and revision-audited.
- Dedicated subsystem-owned metadata must be updated through its established owner paths rather than bypassed.
- Echo Datasets, individualized person models, and LLM integration remain outside this offline V2 implementation scope.

## Next implementation sequence

1. Complete the canonical field/ownership inventory and explicitly define the schema envelope, versioning, and field metadata.
2. Define the persistent workspace lifecycle and storage contract, scoped per creation/edit operation and persona.
3. Define shared intent-to-specification and conversational validation contracts for both `CREATE_PERSONA` and `MODIFY_PERSONA`.
4. Finish the ordinary chat and internal/voice message-sequence audit; distinguish the persona prompt package from the full assembled request and provider-normalized payload.
5. Add tests for schema parity, draft isolation, cross-session workspace recovery, clarification/approval states, atomic revision application, and preservation of unrelated fields.
6. Complete create → database → GET → edit → PUT → GET round-trip coverage, including dedicated subsystem ownership boundaries.
7. Only then implement the V2 orchestration path and connect the AI Guide without exposing new expert-mode navigation.

## First implementation target

Start by formalizing the canonical schema metadata and workspace envelope in `PERSONA_SPEC_CONTRACT.md`. The existing response-focus editor and zero-fidelity fixes remain in place. Do not create a second field model or write proposed revisions directly into active persona rows.
