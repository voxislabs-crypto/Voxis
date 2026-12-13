# Persona Specification Contract — V2

Status: Contract discovery in progress. This document records the verified current pipeline and the proposed contract boundary; it does not claim that a versioned contract is implemented.

## Product and architecture decisions

1. The AI Guide remains the primary, conversational persona-creation experience.
2. The detailed PersonalityForm remains an internal/expert creation capability for now. Do not add a public navigation entry point or expose an expert-mode toggle as part of this contract work.
3. The Persona Editor remains a separate post-creation editing workspace. It is not a replacement for the detailed creation form.
4. V2's primary responsibility is specification fidelity: every supported authored field must be represented, validated, persisted, restored, and delivered to its intended runtime consumer.
5. Platform-wide observability belongs to Voxis architecture, not exclusively to Persona V2.
6. The SQL model, backend API, and creation UI must share one explicit contract. Runtime delivery is a required downstream mapping, but is a distinct acceptance gate from persistence.
7. Keep Hypatia (ID 910436) as a disposable validation fixture; do not mutate or delete it during initial contract work.
8. Preserve the existing LLM-independent Socially Adaptable Component as an independently testable subsystem. LLM integration is not part of the first contract-fidelity slice.

## Verified current topology

- AI Guide: `frontend/src/components/VoxisTab.jsx`; primary conversational creation surface.
- Character Request / legacy builder route: `frontend/src/App.jsx` routes `activeView === "builder"` to Quick Create or Advanced.
- Quick Create: `frontend/src/components/QuickPersonalityCreator.jsx`; a thinner, research-oriented flow.
- Detailed creation form: `frontend/src/components/PersonalityForm.jsx`; full character-sheet controls and create/update payload.
- Post-creation editor: `frontend/src/components/PersonaEditor.jsx`; separate editor for an existing selected persona.
- API boundary: `backend/controllers/personalityController.js`.
- SQL mapping and row normalization: `backend/models/personalityModel.js`.
- Primary LLM prompt assembly: `buildPersonaPromptPackage()` in `backend/services/llmService.js`; the controller's `generateSystemPrompt()` is a narrower legacy/base prompt generator, not the whole runtime assembly path.

## Existing persisted contract surface

The live `personalities` table currently has these 46 columns:

`id, name, description, traits, quirks, mood, systemPrompt, sourceQuery, sourceUrls, researchSummary, speechStyle, notablePhrases, researchSources, voiceProfile, behaviorRules, goals, coreValues, creativeContext, moodBaseline, moodState, moodSensitivity, expressionProfile, bigFiveProfile, alignmentProfile, expressionStyle, ownerId, responseFocusProfile, prosodyTemplate, prosodyTemplatePath, prosodySourceUrl, prosodyUpdatedAt, voiceSampleAnalysis, voiceSampleSelectedAt, gender, avatarImageUrl, singingProfile, emotionDrift, llmConfig, stateFlaws, vocalMannerisms, cloneEngine, cloneReferenceClipPath, cloneRvcPackId, cloneUpdatedAt, voiceTags, narrativeMode`.

Most structured fields are JSON serialized in TEXT columns. The current table does not contain a persona specification schema/version column.

## Physical schema baseline (read-only inspection, 2026-12-12)

The live SQLite `PRAGMA table_info(personalities)` confirms 46 columns. This is the physical persistence baseline, not yet a complete typed application-level schema. SQLite affinity and JSON serialization must not be mistaken for the canonical logical type.

| Column | SQLite type | Nullable | SQL default / storage note |
|---|---|---:|---|
| `id` | INTEGER | No (PK) | Database-generated primary key |
| `name` | TEXT | No | No explicit default |
| `description` | TEXT | No | No explicit default |
| `traits` | TEXT | No | JSON array |
| `quirks` | TEXT | No | JSON array |
| `mood` | TEXT | No | No explicit default |
| `systemPrompt` | TEXT | No | No explicit default |
| `sourceQuery` | TEXT | No | `''` |
| `sourceUrls` | TEXT | No | JSON array, `[]` |
| `researchSummary` | TEXT | No | `''` |
| `speechStyle` | TEXT | No | `''` |
| `notablePhrases` | TEXT | No | JSON array, `[]` |
| `researchSources` | TEXT | No | JSON array, `[]` |
| `voiceProfile` | TEXT | No | JSON object; SQL default includes voice engine/provider defaults |
| `behaviorRules` | TEXT | No | JSON array, `[]` |
| `goals` | TEXT | No | JSON array, `[]` |
| `coreValues` | TEXT | No | JSON array, `[]`; API/model exposes this as `values` |
| `creativeContext` | TEXT | No | `'default'` |
| `moodBaseline` | TEXT | No | JSON object, `{}` |
| `moodState` | TEXT | No | JSON object, `{}` |
| `moodSensitivity` | REAL | No | `1.0` |
| `expressionProfile` | TEXT | No | JSON object; preset and numeric defaults |
| `bigFiveProfile` | TEXT | No | JSON object; five dimensions default to `0.5` |
| `alignmentProfile` | TEXT | No | JSON object; disabled / `true_neutral` default |
| `expressionStyle` | TEXT | No | JSON object; sentence style, interruption rate, energy, rules defaults |
| `ownerId` | INTEGER | Yes | Ownership metadata; not a persona-authored attribute |
| `responseFocusProfile` | TEXT | No | JSON object; `balanced` default lens and empty lens list |
| `prosodyTemplate` | TEXT | No | JSON object, `{}` |
| `prosodyTemplatePath` | TEXT | No | `''` |
| `prosodySourceUrl` | TEXT | No | `''` |
| `prosodyUpdatedAt` | TEXT | No | `''` |
| `voiceSampleAnalysis` | TEXT | No | JSON object, `{}` |
| `voiceSampleSelectedAt` | TEXT | No | `''` |
| `gender` | TEXT | No | `''` |
| `avatarImageUrl` | TEXT | No | `''` |
| `singingProfile` | TEXT | No | JSON object, `{}` |
| `emotionDrift` | TEXT | No | JSON object, `{}` |
| `llmConfig` | TEXT | No | JSON object, `{}` |
| `stateFlaws` | TEXT | No | JSON object; default includes disabled intoxication channel |
| `vocalMannerisms` | TEXT | No | JSON object; default frequency and empty items |
| `cloneEngine` | TEXT | No | `''` |
| `cloneReferenceClipPath` | TEXT | No | `''` |
| `cloneRvcPackId` | INTEGER | Yes | Subsystem reference metadata |
| `cloneUpdatedAt` | TEXT | No | `''` |
| `voiceTags` | TEXT | No | JSON array, `[]` |
| `narrativeMode` | INTEGER | Yes | Boolean-like storage; model normalizes to boolean |

### Canonical schema interpretation rules

- The canonical application schema must define logical types independently of SQLite affinity: strings, finite numbers, booleans, arrays, typed objects, nullable references, and subsystem-owned metadata.
- JSON-backed TEXT columns must be parsed into their logical JSON type at the model boundary and serialized only at persistence boundaries.
- `id` and `ownerId` are persistence/authorization metadata, not natural-language persona attributes. They belong in the specification envelope or persistence context, not the editable persona payload.
- The database column `coreValues` is exposed by the model/API as `values`; the canonical field identifier must be decided explicitly before a versioned contract is frozen. Do not silently rename it during migration.
- `narrativeMode` is physically nullable despite the model normalizing it to a boolean. The canonical contract must define its default and null migration behavior explicitly.
- SQL `NOT NULL` defaults are storage fallbacks, not proof that a value was explicitly authored. Provenance must be represented separately.
- This inventory does not yet certify every nested object property, enum, numeric range, sanitizer limit, or dedicated endpoint. Those must be extracted from the authoritative validators and subsystem owners before implementation.

## Initial field ownership and mapping inventory

| Field group | Creation form / source | API and SQL status | Runtime status / notes |
|---|---|---|---|
| Identity: name, description, mood | PersonalityForm | API sanitized; SQL columns | Included in runtime prompt assembly |
| Traits, quirks, notable phrases, speech style | PersonalityForm | API sanitized; SQL columns | Included in runtime prompt assembly and voice guardrails |
| Behavior rules, goals, core values | PersonalityForm | API sanitized; SQL columns (`coreValues` stores API `values`) | Used in prompt package; also consumed by behavior/council services |
| Research query, URLs, summary, sources | PersonalityForm/research workflow | API sanitizes; SQL columns | Summary enters prompt; sources are provenance/authoring data |
| Response-focus profile | PersonalityForm (recently wired) | API sanitizer; SQL `responseFocusProfile`; create/update handlers persist it | LLM service normalizes/selects active response lens; exact empty-vs-derived semantics need contract decision |
| Big Five | PersonalityForm | API clamps to 0–1; SQL JSON column | Formatted into runtime prompt; also used by other services |
| Alignment | PersonalityForm | API validates enabled/alignment; SQL JSON column | Formatted into runtime prompt and used in derived response focus |
| Expression style and cadence | PersonalityForm | API normalizes; SQL JSON column | Formatted into runtime prompt and used by expression/cadence services |
| Expression profile / avatar controls | PersonalityForm | API sanitizer/SQL JSON or text columns | Expression profile persists; avatar URL persists; runtime consumers need explicit field mapping tests |
| State flaws | PersonalityForm; PersonaEditor (four supported channels) | API uses `normalizeStateFlaws`; SQL JSON column | Runtime state-flaw prompt section; contract currently supports `intoxication`, `fatigue`, `agitation`, `focus`, and `_meta.lastUpdatedAt`; unknown channel keys are intentionally not preserved by the normalizer |
| Vocal mannerisms and SFX | PersonalityForm | API sanitizer; SQL JSON column | Runtime prompt/SFX services; SFX tags are allow-listed |
| Voice profile | PersonalityForm plus dedicated voice tools | API sanitizer; SQL JSON column | Voice subsystem consumes it; engine-specific metadata can be maintained by dedicated tools |
| Prosody template/source, voice sample analysis/selection | Dedicated post-save voice workflows | SQL columns and dedicated endpoints | Not fully authored by the general form; treat as subsystem-managed fields |
| Gender, singing profile, emotion drift, LLM config | Not represented as full controls in PersonalityForm | SQL columns and API update support vary by field | Separate subsystem/advanced configuration ownership must be documented; do not silently clear on form save |
| Clone metadata and voice tags | Dedicated voice/clone subsystem | SQL columns | Not owned by the general creation form |

## Verified fidelity risks

1. Numeric payload construction in PersonalityForm previously used expressions such as `Number(value) || fallback`, collapsing intentional zero values into nonzero defaults. The affected state-flaw, SFX, and mood-sensitivity payload fields now use finite-number handling, and controller regression coverage verifies explicit zero mood sensitivity is clamped to its documented minimum (`0.1`) rather than replaced with `1.0`. The minimum is a domain constraint: zero is preserved as input intent, then normalized to the nearest valid value.
2. A second zero-loss defect existed on database retrieval: `personalityModel.normalizeRow()` restored `expressionStyle.interruptionRate` using `Number(value) || 0.3`, converting a persisted zero into `0.3`. This now uses `normalizeInterruptionRate()`, with regression tests for numeric/string zero, missing values, and invalid values.
3. API sanitizers intentionally clamp, truncate, normalize, or substitute values. Those transformations must be explicit in the contract, with limits and defaults documented rather than treated as lossless passthrough.
4. Response-focus sanitization caps lenses at eight, drops duplicate normalized IDs (first occurrence wins), and bounds nested arrays. It now resolves a requested default lens that does not exist to `balanced` when present, otherwise to the first valid lens. On both create and update, an absent profile or a profile with zero valid lenses resolves to `deriveDefaultResponseFocusProfile(...)`; runtime `ensureResponseFocusProfile()` independently derives a profile if the stored profile is absent or has no lenses. Therefore the current contract has only two effective states: a non-empty custom profile, or automatic derivation. An intentionally disabled/empty profile is not representable. A future versioned contract should introduce an explicit mode (`auto`, `custom`, or `disabled`) before offering a UI control for disabling lenses; do not infer `disabled` from an empty array.
5. The form hydrates some fields from defaults when persisted values are absent. The contract must distinguish legacy/missing data from an authored value equal to the default.
6. PersonaEditor has its own draft and save path. Its payload begins by spreading the existing personality, but nested `stateFlaws` and `vocalMannerisms` are rebuilt. The API's vocal-mannerism sanitizer is an explicit whitelist (`items`, `frequency`, `sfxTags`, `sfxMode`, `sfxFrequency`, `sfxPlacement`, `sfxEarlyOffset`); state-flaw normalization is an explicit whitelist of four channels plus `_meta.lastUpdatedAt`. PersonaEditor now carries forward the supported state-flaw `_meta` object. It also now treats a blank numeric editor field as missing (use the field fallback), while preserving an explicitly entered zero. Remaining editor parity work includes runtime/UI tests and verification of all fields owned by dedicated voice workflows.
7. The controller's `generateSystemPrompt()` includes a subset of fields. The runtime's `buildPersonaPromptPackage()` is broader and includes values, goals, Big Five, alignment, expression style, active goals, and active response lenses. Tests must target the actual runtime package as well as any persisted `systemPrompt`.
8. Create and update use separate code paths and must be tested separately. Update must preserve fields owned by dedicated subsystems when those fields are absent from the form payload.

## Proposed contract rules

- Define a canonical `PersonaSpecification` object with an explicit schema version. Do not add a SQL version column until migration strategy and compatibility behavior are agreed and tested.
- Every field must declare: owner, type, required/optional status, allowed range/enum, default policy, normalization policy, persistence representation, hydration mapping, and runtime consumer(s).
- Distinguish at minimum: absent, intentionally empty, explicitly set to default, unsupported, and subsystem-managed.
- Defaults may be applied only when the contract says they are appropriate; a missing field must not be mistaken for a user-authored default.
- Preserve valid zero/false values. Never use truthiness as numeric presence validation.
- Create, GET/list hydration, edit, PUT, and runtime assembly must have round-trip tests.
- Any field not consumed at runtime must be explicitly marked authoring-only or subsystem-managed, not implied to affect behavior.
- Keep the public AI Guide workflow conversational. Expert-form access is a future GUI decision and is outside this implementation slice.

## Runtime delivery audit — initial verified matrix

The primary text-persona prompt is assembled by `buildPersonaPromptPackage()` in `backend/services/llmService.js`. It is called from both the standard chat and internal/voice chat paths. The returned prompt is therefore the shared text identity layer, but it is not the entirety of persona runtime: turn composition, mood, voice, prosody, singing, and clone services add downstream behavior.

| Field / group | Verified runtime consumer | Delivery classification |
|---|---|---|
| name, description | `buildPersonaPromptPackage()` identity block | Direct text prompt |
| traits, quirks, behaviorRules | Prompt sections; traits/rules also shape voice guardrails and other behavior | Direct text prompt + service inputs |
| speechStyle, notablePhrases | Prompt speech/style section and voice guardrails; speechStyle also contributes to voice identity inference | Direct text prompt + voice service |
| vocalMannerisms | Prompt mannerism section; SFX tags become explicit inline tag instructions; SFX controller consumes configured tags | Direct text prompt + SFX runtime |
| stateFlaws | `buildStateFlawPromptSection()` in primary prompt; state-flaw directives also exist in utterance planning | Direct text prompt + turn behavior |
| mood, moodBaseline, moodSensitivity | Prompt mood/dominance; mood engine sensitivity; per-turn mood pipeline and voice/prosody modulation | Dynamic affect runtime |
| Big Five, alignmentProfile | Formatted into primary prompt; alignment also contributes to derived response-focus behavior | Direct text prompt + derived selection |
| expressionStyle | Primary prompt formatting and voice guardrails; chat/internal controllers expose expression energy to turn context | Direct text prompt + turn/voice context |
| values/coreValues, goals | Values and goals sections in primary prompt; active goal selection adds a per-turn goal prompt | Direct text prompt + goal selection |
| responseFocusProfile | Normalized/selected by `llmService`; active lens prompt is appended per turn | Dynamic prompt selection |
| researchSummary | Included in identity/background prompt section | Direct text prompt |
| researchSources, sourceUrls | Available to policy/evidence paths as source provenance; not equivalent to researchSummary and not generally injected as a full source list in the base persona prompt | Provenance / policy context |
| creativeContext, narrativeMode | Narrative presentation resolver determines whether narrative framing is actually enabled; creativeContext also sets prompt budget and antagonist-memory behavior | Prompt/runtime policy |
| singingProfile, emotionDrift | Turn composition and chat controller calculate singing pressure/activation; per-turn singing instruction is injected separately | Dynamic turn composition |
| voiceProfile, gender | TTS profile sanitization, engine/voice routing and identity resolution; explicit gender takes priority in presentation inference | Voice runtime |
| prosodyTemplate, voiceSampleAnalysis, prosodySourceUrl | `compileProsodyEnvelope()` derives cadence, rhythm, contour, rate, intensity, and provider-specific prosody controls | Voice/prosody runtime |
| clone metadata | Clone metadata lookup and engine selection (including OpenVoice/RVC paths) | Subsystem-owned voice runtime |
| llmConfig | Verified in Council of Echoes `councilService` as per-personality provider configuration; this is not evidence that standard chat uses per-persona provider routing | Council-specific runtime |
| avatarImageUrl | Rendered by ChatWindow, NeuralCore, PersonalityList, and App persona presentation | Presentation runtime; not behavioral |
| voiceTags | No consumer found in the searched backend or frontend source trees. Additionally, the standard `getPersonalityById()` and `getAllPersonalities()` SELECT projections omit this column, even though the physical table stores it | Confirmed read-hydration gap in the general personality model path; consumer/use remains unresolved |
| cloneEngine, cloneReferenceClipPath, cloneRvcPackId, cloneUpdatedAt | Physical columns exist and dedicated clone subsystem paths may own them; standard `getPersonalityById()` and `getAllPersonalities()` SELECT projections omit these columns | General model hydration gap; trace dedicated clone lookup/write paths before deciding whether to add to general projections |
| systemPrompt | Not part of the primary `buildPersonaPromptPackage()` inputs; consumed by the separate Council prompt builder if populated. Search found no standard chat call site for `generateSystemPrompt()` | Council-specific / legacy authoring field; standard chat delivery not established |

### Runtime caveats established so far

- Prompt inclusion is not a guarantee of model compliance. It proves delivery into the constructed prompt, not behavioral adherence.
- The primary prompt is bounded by a creative-context-specific character budget. Trait, rule, quirk, phrase, value, and goal sections have local caps; the final prompt may be truncated. A field can therefore be selected for delivery but omitted or cut off in a particular turn. Debug output exposes section counts and now also reports the pre-truncation source character count, whether final truncation occurred, and the number of characters removed; it still does not provide a complete per-field delivery ledger.
- Final truncation is a prefix-preserving operation: `truncateText()` keeps the beginning of the assembled prompt and removes its tail. Before that operation, the builder may remove the entire alignment block if over budget. Consequently, late prompt sections (including some memory/context, user context, active-goal, influence, and continuity material) are at greater risk of being clipped than the identity and early behavioral sections. This is a delivery-order risk, not evidence that those fields are absent from the source specification.
- In standard chat, the completed persona prompt begins the request as the first system message, followed by conversation history. The controller then adds turn-specific context: interaction capability, optional vision context, mode policy, optional scientist evidence, shared-memory messages, optional web-search context, periodic persona anchor, ordered behavior-composition fragments (mood/residual/micro-variation/singing as applicable), raw recalled history, and the current user message. Persona-drive retrieval may replace/augment the assembled messages before generation. The exact sequence is path- and turn-dependent.
- In internal/voice chat, `buildInternalChatMessages()` starts with the persona prompt, then optional extra context, shared memory (or fallback user memory), raw history, optional visual memory, optional live-vision context, optional mood fragment, and the normalized conversation messages. The controller then inserts ordered behavior-composition system messages immediately before the last user message and prepends Interaction Core plus applicable mode/scientist policy sections.
- The provider boundary in `requestChatCompletionOnce()` calls `normalizeMessagesForProvider(messages, config)` and sends that normalized sequence in the chat-completions payload. Therefore the persona prompt package, controller-assembled message sequence, provider-normalized messages, and actual provider request are distinct audit layers. Existing token estimation is performed on controller-assembled messages before provider normalization; exact provider-token accounting is not yet established.
- These message sequences prove that the persona prompt is only one component of the final request. They do not prove that every field survives prompt-package truncation or that the provider accepts the complete sequence. The final provider payload and token accounting remain acceptance targets.
- Voice/prosody fields do not primarily affect text prompt wording. They are consumed downstream by TTS and prosody compilation, so they need separate voice-runtime acceptance tests.
- The generic `updatePersonality()` statement updates the core persona fields plus `singingProfile`, `emotionDrift`, and `llmConfig`, but deliberately does not update prosody template/source fields, voice-sample selection metadata, clone metadata, or `voiceTags`. Dedicated voice/clone endpoints and services own some of those fields. V2 must use an explicit field-owner registry and route each write accordingly; sending a full generic object is not proof that every property is persisted.
- The generic `getPersonalityById()` and `getAllPersonalities()` SELECT projections also omit `cloneEngine`, `cloneReferenceClipPath`, `cloneRvcPackId`, `cloneUpdatedAt`, and `voiceTags`. This is separate from write ownership: a field may be persisted by a dedicated path but absent from the ordinary hydrated persona object. Before V2 claims schema parity, every field needs a verified read path and an authorized write path, whether general or subsystem-specific.
- `llmConfig` is confirmed for Council of Echoes, not yet confirmed for the ordinary chat provider path.
- `avatarImageUrl` has identified presentation consumers. `voiceTags` has no consumer found and is omitted from the general model SELECT projections. Clone metadata columns are also omitted from those projections; dedicated clone ownership must be traced before any projection change.

## Next implementation sequence

1. Finish authoritative validator and subsystem-owner extraction for every canonical field, including nested properties, enum values, numeric bounds, sanitizer limits, defaults, null/empty semantics, and dedicated write endpoints.
2. Resolve canonical naming for API `values` versus SQL `coreValues`, and define explicit migration behavior for nullable `narrativeMode` and any legacy null/malformed JSON values.
3. Define a versioned field registry from which runtime validation, workspace validation, and future UI metadata can be generated or checked. Do not hand-maintain divergent field lists.
4. Specify workspace schema, lifecycle transitions, event vocabulary, concurrency/rebase behavior, provenance, and retention policy.
5. Finish remaining frontend/backend consumer traces and the full provider-message audit, including provider normalization and token accounting.
6. Add focused runtime tests for prompt inclusion/truncation visibility, response-focus selection, singing composition, prosody compilation, and subsystem-owned voice writes.
7. Complete isolated create → database → GET → edit → PUT → GET coverage for all supported fields, preserving unrelated fields and ownership boundaries.
8. Implement the offline workspace repository and lifecycle service, then shared `CREATE_PERSONA` / `MODIFY_PERSONA` orchestration and conversational clarification/approval states.
9. Connect the AI Guide to the shared V2 operation interface without exposing new expert-mode navigation.
10. Run migration, isolation, recovery, concurrency, authorization, and end-to-end acceptance tests before enabling V2 by default.

## Persona V2 operating contract — agreed direction

### One canonical schema for creation and modification

- Creation and modification MUST operate on the same canonical persona specification schema: identical field identifiers, types, nested structures, defaults, validation rules, and ownership metadata.
- The construction workspace is not a reduced or approximate shadow schema. It holds the same specification shape that a persisted persona uses.
- No construction-only field may masquerade as a canonical persona attribute. Workspace/session metadata is kept in separate envelope metadata.
- V2 has two primary operations: `CREATE_PERSONA` and `MODIFY_PERSONA`. They share the same intent interpretation, specification inspection, validation, and persistence mechanisms; only the starting state and operation differ.
- V2 has full schema visibility and may propose changes to any canonical field. Controlled validation means type/range/ownership/consistency checks and user-facing explanation, not an arbitrary restricted subset of fields.

### Persistent construction workspace

- V2 exclusively owns the construction workspace. It is available during initial creation and later explicit specification-editing workflows.
- Each in-progress persona operation has an isolated logical workspace. The underlying persistence store may be shared, but records are scoped by workspace, operation, persona, and owner.
- The workspace persists structured working state across turns and sessions so V2 does not depend on the live conversation buffer as its only source of continuity.
- The workspace stores the working specification, source/intent notes, unresolved questions, inferred-vs-explicit status, validation findings, proposed changes, and revision metadata.
- Ordinary persona runtime does not receive unrestricted access to V2 construction workspaces. This is not Echo Datasets, general conversational memory, or a permanent runtime knowledge store.
- Initial creation and later modification both use the same canonical schema. A later edit reopens or creates a scoped workspace seeded from the currently persisted persona specification.

### Proposed canonical envelope and workspace persistence (design target; not implemented)

The workspace record is an operation envelope around the canonical specification. It must not create a competing persona schema.

Illustrative shape (logical contract, not production code):

```ts
type PersonaOperation = "CREATE_PERSONA" | "MODIFY_PERSONA";

type AttributeProvenance =
  | { kind: "user_explicit"; sourceEventId: string }
  | { kind: "inferred"; rationale: string; confidence?: number }
  | { kind: "system_default"; defaultKey: string }
  | { kind: "unresolved"; question: string };

interface PersonaSpecificationEnvelope {
  schemaId: "voxis.persona";
  schemaVersion: number;
  specification: CanonicalPersonaSpecification;
  provenance: Record<string, AttributeProvenance>;
}

interface PersonaWorkspace {
  workspaceId: string;
  ownerId: number;
  operation: PersonaOperation;
  targetPersonaId: number | null;
  status: "draft" | "reflecting" | "awaiting_clarification"
    | "awaiting_approval" | "validating" | "ready_to_apply"
    | "applied" | "failed" | "abandoned";
  basePersonaRevision: string | null;
  working: PersonaSpecificationEnvelope;
  createdAt: string;
  updatedAt: string;
}
```

`CanonicalPersonaSpecification` is a type generated from the single field registry/versioned contract. It contains the same logical persona fields for both operations; it is not a separate reduced TypeScript interface for each workflow. Provenance and workspace lifecycle are envelope metadata, not extra persona columns.

- `persona_workspaces`: one isolated workspace per creation or modification operation, with owner scope, optional target persona ID (null for a new persona), operation type, lifecycle status, canonical schema version, base persona revision/version, timestamps, and the current working-specification JSON snapshot.
- `persona_workspace_events`: append-only events keyed by workspace and sequence, recording user intent, V2 interpretation, clarifications, proposed changes, approvals, validation outcomes, application results, and recovery checkpoints.
- The `working_specification` snapshot contains the canonical persona fields and their canonical types. Workspace lifecycle and conversational metadata live in separate columns/tables and never become persona fields.
- Modification workspaces are seeded from a consistent snapshot of the selected persona. The base revision is retained so V2 can detect if another editor changed the persona before applying its proposal.
- Workspace recovery reconstructs the latest working state from the snapshot plus subsequent events. Event records provide auditability; they do not replace the canonical persona row.
- A successful apply writes only the validated canonical specification through the established persistence/ownership layer, then records the resulting revision. Failed or abandoned workspaces do not partially modify the active persona.
- Retention, cleanup, concurrency conflict handling, and whether completed workspaces are archived indefinitely remain implementation decisions. No automatic expiry or deletion is assumed.

### Lifecycle and transition invariants

- `draft → reflecting → validating` is the normal construction path; clarification and approval states may pause/resume it.
- `MODIFY_PERSONA` must retain its base persona revision. If the active persona changes before apply, validation must stop and require a rebase/review rather than overwrite concurrent edits.
- `applied` is terminal for that workspace revision. Further changes create a new revision/workspace or an explicitly versioned continuation; they do not rewrite the historical applied event.
- `failed` and `abandoned` workspaces remain distinguishable from successfully applied specifications. They never imply a partial persona save.
- Authorization is bound to the exact proposal/revision being applied. Any material change after approval invalidates that approval and requires renewed authorization.

### Conversationally intelligent specification management

- Users express desired outcomes in natural language; they are not required to name database columns or schema fields.
- V2 interprets intent, inspects the current specification, identifies affected fields and dependencies, and prepares a proposed revision.
- When intent is ambiguous or materially underdetermined, V2 asks a concise natural-language clarification rather than guessing.
- Before applying a material revision, V2 explains in ordinary language what it understood, what it proposes to change, what it intends to preserve, and why. It obtains the appropriate user authorization.
- After application, V2 reports what actually changed. Proposed, approved, applied, and failed changes remain distinguishable in the audit trail.
- Validation is both machine-enforced and conversationally legible: constraints are checked structurally, while conflicts and consequences are explained naturally.
- Explicit user facts, inferred attributes, system defaults, and unresolved items remain distinguishable. Inferences must not silently become confirmed attributes.

### Revision safety and atomicity

- The active canonical specification remains unchanged while V2 reflects or prepares a proposed revision.
- V2 maintains separate current, working/proposed, and validated/applied states.
- Applying a revision is an explicit, validated operation. It must preserve unrelated fields and use atomic persistence or equivalent rollback-safe semantics.
- Revision history records the target persona, changed fields, before/after values or safe diffs, user intent, interpretation, authorization, validation result, and timestamp.
- Dedicated subsystem-owned fields (for example voice/clone/prosody metadata) remain subject to their established ownership and endpoint rules even though V2 can inspect the full canonical schema. V2 must route changes through the correct owner rather than bypassing it.

### Explicitly deferred

- Echo Datasets and persona-specific knowledge/perception of individual people are future work, not part of the current Persona V2 construction workspace.
- LLM integration is not a dependency of offline Persona V2.
- No new expert-mode navigation or public exposure of the detailed form is implied by this contract.

## Safety rails

- No mutation of Hypatia or production persona rows for test purposes.
- No public expert-mode GUI exposure in this phase.
- No staging, committing, pushing, or cleanup of unrelated workspace changes without explicit approval.
- No activation of disabled state flaws or other dormant configurations to make a persona appear complete.
