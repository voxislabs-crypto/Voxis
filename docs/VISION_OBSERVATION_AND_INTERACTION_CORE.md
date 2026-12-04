# Canonical Vision Observation and Interaction Core

## Direction

`backend/services/visionObservation.js` is the canonical observation contract. Its TypeScript interfaces are in `backend/types/visionObservation.d.ts`. Chat stills and frames accepted by the internal/live-chat path use this same record; legacy visual events and approved notes are compatibility inputs, not a second structured model.

An observation has `observationId`, `mediaId`, `timestamp`, `sourceType: "vision"`, `sceneSummary`, `entities`, `actions`, `states`, `relations`, `changeType`, application-filled `relevance`, `links`, `provenance`, and optional `embedding`. Epistemic status is limited to `observed`, `inferred`, and `unknown`; confidence is bounded from 0 to 1. No tracking or spatial fields are defined.

The vision model returns only the perception fields (`sceneSummary`, `entities`, `actions`, `states`, `relations`, and `changeType`). The application validates that response and adds IDs, timestamps, media references, provenance, relevance defaults, and links. The perception prompt receives no current message, goals, open loops, memory decisions, or question instructions.

## Write and use path

1. Validate incoming JPEG frames.
2. Save media separately from the observation. `mediaId` is the public reference; the `VisionMediaStore` interface permits a future non-local adapter. The default local adapter stores under `backend/storage/vision`; `VOXIS_VISION_PHOTOS_DIR` can override that absolute path.
3. Analyze each frame into canonical perception, then persist an observation in `vision_observation_records`. Chat-frame observations are recorded regardless of relevance and are short-lived working records.
4. Score observations in application code against the current message, open loops, goals, and matched memory facts. Relevance is persisted on the observation.
5. Inject only observations at or above the relevance threshold, with explicit untrusted/staleness framing. Eligible observations can create idempotent working-memory candidates carrying vision provenance plus observation/media references and a `links[]` scaffold. Candidates use normal memory retrieval with compact visual framing. They are not promoted; MCC/CRC and dual-regulator promotion are out of scope.
6. A single targeted vision question is optional and flag-gated (`VOXIS_VISION_QUESTION_ENABLED`); it requires both sufficient relevance and useful uncertainty.

The standard chat response may still receive the attached image as direct user input for compatibility. That does not create another persistence model: analysis, stored records, relevance, and visual-memory retrieval all use the canonical observation.

## Legacy mapping

`mapLegacyVisualObservation()` maps existing flat rows for the compatibility reader:

- An automatic event's `Observed:` text becomes an observed description attribute; any `Inference:` text becomes a separate inferred attribute. Legacy confidence, source model, timestamp, and row ID are carried into provenance.
- New approved notes write canonical records with an observed description and `provenance.userConfirmed: true`; they do not expire. Approval is provenance, not a fourth epistemic status. Existing approved flat rows are mapped in the compatibility reader.
- Legacy rows are rendered as explicitly marked compatibility context. New automatic-event capture and newly approved notes write structured records. Existing flat rows remain readable until a later migration/retirement pass.

## Interaction core and persona overlay

The interaction core is shared and persona-agnostic: it supplies soft `genuine | mixed | scene` mode, concise grounding, interaction policy, and constraints. The current mode resolver honors an explicit per-turn `interactionMode` (`genuine`, `mixed`, or `scene`), responds to explicit mode corrections in the current message, and otherwise uses conservative cues, defaulting to mixed. Corrections apply to the current reply only; they are not persisted as preferences. The prompt directs the persona to adapt without defending its prior tone.

The persona's frame is a lens on reality, not a relocation of the user into its original story. In genuine and mixed modes the core prevents treating the user as an NPC, sidekick, or stand-in; scene roles are allowed only as explicitly invited, with the user remaining a real participant.

`chatController` constructs this context after vision relevance is known. The core section precedes `You are <persona>` and the identity block, so core constraints/policy/grounding precede persona color. Internal and voice turns use a separate preceding core system message so interruption context cannot consume the persona prompt budget. Live-call reconciliation is enabled by core policy and includes the validated interrupted draft, delivered text, and interjection. Vision grounding is marked untrusted and possibly stale. Existing mood, memory, goals, speech, and TTS systems remain in place; the core does not replace them.

## Next steps

- Connect any additional call-frame producer to the existing shared capture entry point; no continuous tracking is included here.
- Migrate or retire approved flat-note rows and their CRUD path after compatibility usage is measured.
- Add normal retrieval/ranking for persisted visual candidates against richer open-loop and memory signals; keep relevance application-owned.
- Replace the local media adapter with an object-storage implementation behind `VisionMediaStore` when deployment needs it.
- Add richer interaction-mode calibration only if explicit feedback signals and repair needs emerge; keep mode revisable, persona-independent, and separate from persistent Kids/Scientist policy mode.

Ekko spatial data, live continuous tracking, council promotion, and dual-regulator changes are intentionally excluded.
