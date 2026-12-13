# Persona Overlay Database and Patch Mapping

**Status:** Architecture review complete; implementation not started  
**Created:** 2026-12-11  
**Parent plan:** docs/mirror/PERSONA_SOVEREIGNTY_FOUNDATION_PLAN.md  
**Purpose:** Align the future persona snapshot and adaptation patch system with the current Voxis SQLite schema.

## 1. Executive finding

The current schema already stores most persona configuration, but it is denormalized across the personalities row and related state tables. Many personality fields are JSON-serialized TEXT columns. The model layer normalizes these columns into JavaScript objects and arrays.

This is workable for current application behavior, but it is not a safe patch contract for autonomous adaptation. A future patch must identify one exact field path, validate its type and bounds, check its authority, apply only that path, and record the before/after values and snapshot lineage. It must not pass a partially reconstructed personality object through the broad updatePersonality() operation.

**Recommendation:** Keep the current operational schema as the source of live configuration for now. Add a dedicated, versioned overlay-patch and snapshot layer that maps canonical field paths to existing columns and JSON paths. Do not migrate all personality fields into new tables merely to support the first version.

## 2. Current schema map

### 2.1 personalities — primary configuration row

The live table contains the persona's primary configuration. The following grouping is a logical classification for the future patch contract, not a claim that every field is currently writable.

| Domain | Existing fields | Proposed initial authority |
|---|---|---|
| Identity | name, description, traits, quirks, creativeContext, narrativeMode | Owner-controlled; read-only to persona |
| Core behavioral definition | systemPrompt, behaviorRules, goals, coreValues, bigFiveProfile, alignmentProfile | Owner-controlled; persona may inspect only explicitly exposed fields |
| Expression overlay candidates | speechStyle, expressionProfile, expressionStyle, responseFocusProfile | Candidate for bounded proposal and later delegated control |
| Affective baseline | moodBaseline, moodSensitivity | Owner-controlled initially; persona-readable |
| Dynamic affect | mood, moodState, emotionDrift | Runtime-derived; not treated as durable identity patches |
| Voice presentation | voiceProfile, prosodyTemplate, prosodyTemplatePath, prosodySourceUrl, prosodyUpdatedAt, voiceSampleAnalysis, voiceSampleSelectedAt, singingProfile, vocalMannerisms, voiceTags | Separate voice-specific allowlist; references and metadata only where appropriate |
| Runtime/provider configuration | llmConfig | Restricted; never expose credentials or provider secrets |
| Visual/presentation metadata | gender, avatarImageUrl | Owner-controlled; not part of initial adaptive overlay |
| Ownership | id, ownerId | Immutable authority boundary; never persona-writable |
| Research/provenance metadata | sourceQuery, sourceUrls, researchSummary, researchSources, notablePhrases | Preserve provenance; not initial adaptive controls |
| Other operational state | stateFlaws, cloneEngine, cloneReferenceClipPath, cloneRvcPackId, cloneUpdatedAt | Restricted or separately governed; not initial adaptive controls |

The exact current table definition must be re-read at implementation time because the schema is extended during database bootstrap.

### 2.2 Related state tables

| Table | Relevant data | Snapshot treatment |
|---|---|---|
| personality_memory | memory content, type, importance, lifecycle, evidence, provenance, scope | Store a scoped manifest and stable record references; do not duplicate all memory content into each persona snapshot |
| persona_preferences | preference type/content/importance/source/scope/trigger counters | Store scoped manifest and references; keep explicit global and learned user-scoped preferences distinct |
| personality_user_mood | mood state/history/drift keyed by personalityId + userId | Separate user-persona state stream; never merge into global persona identity |
| canonical_turns | owner, persona, channel, lifecycle, turn snapshot | Evidence/reference for a turn, not the persona's canonical snapshot |
| canonical_turn_events | ordered lifecycle events | Evidence/reference for turn outcomes |
| chat_messages | conversational evidence | Reference selected bounded evidence windows; do not bulk-copy history into snapshots |
| memory_council_reviews / memory_decisions | memory review and decision history | Preserve as separate governance evidence; not general persona patch history |
| cognitive_reviews / cognitive_influence_records | cognitive review and bounded influence records | Preserve as separate runtime governance evidence |

Scope and ownership are essential. User-scoped mood, preferences, and memories must never be silently promoted into persona-global state.

## 3. Existing write-path implications

The personality model provides both narrow writers and a broad update path.

- updatePersonality() writes many configuration fields together. It is unsuitable as the direct target of a model-generated partial patch because omitted or defaulted values could overwrite unrelated settings.
- Narrow writers already exist for selected domains, including updatePersonalityVoiceProfile(), updatePersonalityProsodyTemplate(), updatePersonalityVoiceSampleAnalysis(), updateEmotionDrift(), updateMoodState(), and updateStateFlaws().
- Preferences have their own model and scope-aware upsert path.
- Memory has a separate lifecycle and governance path.

The future patch executor must not call the broad updatePersonality() with an LLM-generated object. It should use a dedicated field-path registry and narrow, transactional writers. Each patch is restricted to a registered field path and its validator.

## 4. Canonical patch address

Each proposed change should use a stable address independent of SQL column naming:

- target: persona_overlay
- personalityId: owner-scoped persona identifier
- fieldPath: canonical path, for example expressionStyle.energy or expressionProfile.intensity
- expectedVersion: active overlay/snapshot version on which the proposal was based
- priorValueDigest: digest of the value observed when the proposal was created
- proposedValue: typed value
- rationale: concise reason and expected behavioral effect
- evidenceRefs: observation and turn references
- proposer: persona, observer, Council, owner, or system
- permissionClass: allowlisted authority class
- status: proposed, validated, rejected, accepted, applied, rolled_back, or superseded

The fieldPath is not arbitrary SQL. It is resolved through a static registry mapping a canonical path to a table, column, optional JSON subpath, type validator, bounds, read permission, write permission, and writer function.

## 5. Patch registry and first allowlist

The first implementation should be deliberately small.

| Canonical field path | Existing storage | Initial treatment |
|---|---|---|
| expressionStyle.energy | personalities.expressionStyle JSON | Read; proposal only |
| expressionStyle.sentenceStyle | personalities.expressionStyle JSON | Read; proposal only |
| expressionStyle.interruptionRate | personalities.expressionStyle JSON | Read; proposal only; bounded numeric |
| expressionProfile.calmness | personalities.expressionProfile JSON | Read; proposal only; bounded numeric |
| expressionProfile.intensity | personalities.expressionProfile JSON | Read; proposal only; bounded numeric |
| responseFocusProfile.defaultLens | personalities.responseFocusProfile JSON | Read; proposal only; enum validation |
| speechStyle | personalities.speechStyle TEXT | Read; proposal only; owner approval required |

These are candidate expressive controls, not pre-approved write permissions. Initial persistent application remains owner-approved. Do not include systemPrompt, coreValues, behaviorRules, ownerId, llmConfig, alignmentProfile, moodBaseline, user-scoped mood, memory content, or provider/secret fields in the initial writable registry.

Numeric bounds and allowed enum values must be confirmed against actual consumers before activation. A patch must fail closed if a field is unknown, malformed, outside its range, or no longer matches the version on which it was proposed.

## 6. Atomic application contract

The patch executor should:

1. Resolve personalityId and ownerId and verify ownership.
2. Load the current overlay version and confirm expectedVersion.
3. Resolve fieldPath through the static registry.
4. Validate permission, type, allowed values, numeric bounds, and current value digest.
5. Construct the candidate value without mutating the live row.
6. Validate the resulting full overlay object against the schema.
7. In one SQLite transaction, write only the registered field, append the patch event, and advance the overlay version.
8. Capture or link the resulting persona snapshot.
9. Read the field back and verify it equals the accepted candidate.
10. On any failure, roll back the entire transaction and leave the active overlay unchanged.

Use optimistic concurrency: a patch based on an outdated overlay version must be rejected and re-evaluated, not silently rebased.

A rollback is a new audited patch restoring a prior value. Do not delete the original patch or edit historical snapshots.

## 7. Proposed persistence model

Logical records to evaluate against current migration conventions:

- persona_overlay_versions: active version and snapshot lineage per persona.
- persona_snapshots: immutable snapshot envelope and section manifest.
- persona_snapshot_sections: canonical section payload/reference and digest.
- persona_patch_proposals: proposed field-level changes and evidence.
- persona_patch_events: append-only validation, decision, application, and rollback history.

The first prototype may use a compact immutable snapshot manifest plus append-only patch events. Normalize into separate tables only where indexing, query patterns, concurrency, or retention justify it. Avoid duplicating the same full JSON overlay in multiple locations without a clear need.

## 8. Database migration and compatibility approach

Current database evolution is largely performed in backend/db/db.js through CREATE TABLE IF NOT EXISTS and ensureColumn() checks. Dual-Regulator additions are grouped in backend/services/dualRegulatorSchema.js. These are additive and intended to preserve existing records.

For the new subsystem:

- Follow the existing additive migration style initially, but isolate new schema in a dedicated persona-sovereignty schema module rather than expanding unrelated migration blocks.
- Make migration idempotent and safe on both fresh and existing databases.
- Add indexes for persona/version and proposal status only after confirming query paths.
- Do not rename or repurpose existing personality columns.
- Do not backfill or rewrite live persona data during the first schema introduction.
- Include schema-version and migration tests against both a fresh temporary database and a copy of the current schema.
- Preserve rollback/backup procedures and verify SQLite integrity and foreign keys.
- Never run a destructive migration as part of the initial read-only mapping stage.

## 9. Stage 0 field-mapping deliverable

Before implementation, produce a machine-readable registry and a human-readable matrix with these columns:

- canonical field path;
- current table and column;
- JSON subpath, if any;
- model getter/normalizer;
- current writer(s);
- runtime consumer(s);
- type and current default;
- owner/persona/user scope;
- data classification;
- read permission;
- proposal permission;
- apply permission;
- validator and bounds;
- snapshot inclusion/reference rule;
- rollback behavior;
- tests covering the field;
- unresolved questions.

This prevents the team from guessing where a parameter lives or how changing it propagates into runtime behavior.

## 10. Implementation order

1. Inventory actual schema, models, writers, and consumers. No writes.
2. Complete the canonical field registry and authority classification.
3. Define overlay version semantics and snapshot compatibility.
4. Add isolated schema migration and persistence tests.
5. Implement read-only snapshot capture and field-address resolution.
6. Implement proposal records and diff/preview.
7. Implement owner-approved atomic patch application.
8. Add rollback, concurrency, and regression tests.
9. Only after longitudinal evaluation, consider a separately authorized persona-controlled allowlist.

## 11. Explicit boundaries

- This mapping does not authorize autonomous writes.
- Dual-Regulator Phase 9 remains separately gated and disarmed.
- Phase 12 remains independent.
- The Council can advise but cannot grant permissions.
- Forge code changes require a reviewed implementation specification and explicit authorization.
- Model-internal activation steering remains outside this database-backed overlay patch system.
- No production records, environment flags, or live persona configuration are changed by this document.

## 12. Immediate next action

At the next implementation session, complete Stage 0 by tracing each candidate expressive field from SQLite column through model normalization, runtime prompt/expression consumer, existing writer, and tests. Confirm numeric/enum bounds from actual consumers. Then freeze the field registry before designing the migration or patch executor.
