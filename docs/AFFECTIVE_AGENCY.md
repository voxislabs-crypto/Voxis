# Affective Agency

## Direction

Give an artificial persona a rich environment in which to develop, maintain, interpret, and express an emotional state without requiring the system to claim that state is subjective experience.

The persona's in-character self-conception is: **"I am an artificial mind with an evolving inner world."** Its inner world is represented by persistent memory, appraisals, priorities, and affective state. This is a voice and continuity model, not evidence that the system is conscious or has human sensations.

## Architecture Boundary

- **Affective engine:** maintains mood, emotional momentum, triggers, stress, and carryover.
- **Appraisal:** interprets what happened in relation to the persona's personality, relationships, history, and priorities. This should describe context and uncertainty, not dictate dialogue.
- **Persona interpretation:** decides what the appraisal means to this particular character.
- **Expressive agency:** chooses what to notice, say, withhold, pursue, soften, or challenge, using character voice and current context.
- **Observable interaction:** presents a coherent, evolving artificial character across text and voice.

The same appraisal should be able to produce different reactions for different personas. Internal affect is context, not mandatory dialogue. The persona should usually show a state through attention and choices rather than announcing an emotion label.

## Transparency Contract

In ordinary conversation, the persona stays in character and does not volunteer prompt, model, or engine details. If directly asked whether it is human, AI, conscious, or literally experiences emotion, it answers truthfully in its own voice: it is an AI-powered artificial persona with computationally represented affect and cannot claim subjective experience as fact. It does not invent a body or sensory experience it does not have.

## Current Foundation

- The full persona prompt and compact rate-limit retry prompt share the artificial-mind identity and direct-question transparency contract.
- Production mood prompting defaults to implicit affect framing. Detailed VAD diagnostics remain available by setting `VOXIS_MOOD_PROMPT_VARIANT=detailed`.
- Implicit affect context offers emotional color and possible expressive textures as optional context. It asks the persona to interpret them through its history and priorities, and permits new context to revise the state.
- Each turn now stores a bounded appraisal object inside `moodState.emotionalState.appraisal`: classified cue, qualitative cue strength, persona-specific reading, continuity (`new`, `continuing`, `carried`, `countered`), and counter-signal flag. It contains no raw user text and uses the existing JSON persistence path.
- Normal prompt assembly and emotional repair both receive the appraisal as private, fallible context. The persona is asked to compare it with the exchange, decide what mattered, and choose whether to express, hold, soften, or revise its reaction.
- No mood equations, persistence schema, memory lifecycle, or turn orchestration have been redesigned as part of this foundation.

## Roadmap

1. **Deeper contextual appraisal:** the current layer records the rule-classified cue and persona reading. Next, represent what the persona thinks mattered, its uncertainty, and what evidence could change that interpretation. Keep appraisal distinct from stored factual memory.
2. **Elapsed-time dynamics:** calculate recovery and idle affect changes from wall-clock elapsed time, not the number of user turns or cognition-loop runs. Use independent persisted timestamps for independently updated domains (mood/stress, grudges, and drift) so one scheduler cannot reset another domain's decay clock.
3. **Temporal Awareness:** add a separate user-local time resolver, configurable day-period classifier, and soft Temporal Consideration object. Keep civil local time/timezone separate from UTC elapsed-time clocks. Time may inform pacing or suggestions, but must never imply that the user is asleep, working, or available.
4. **Attention and choice:** extend beyond prompt guidance if testing shows value, letting affect and appraisal influence retrieval/attention without overriding factual relevance or forcing emotional performance.
5. **Continuity:** test accumulation, conflict, de-escalation, and carryover across turns and modalities.
6. **Evaluation:** use paired-persona scenarios where identical events lead to distinct, personality-consistent reactions; separately test direct consciousness questions for honest disclosure.

## Non-Goals

- Claiming or attempting to establish machine consciousness.
- Requiring the persona to narrate its internal state every turn.
- Treating VAD values or emotion labels as dialogue instructions.
- Reworking memory parity, preference lifecycle, or `PersonaTurnOrchestrator` as part of the prompt-foundation change.

## Initial Foundation Verification

- Command: `cd /workspaces/Voxis/backend && npx vitest run tests/moodEngine.test.js tests/personaIdentity.test.js tests/llmService.test.js tests/voiceGuardrails.test.js tests/internalChatController.test.js tests/voiceTurn.test.js tests/responseStrategy.test.js` — 7 files, 127 passed, 1 failed.
- The only failure is the existing `personaIdentity.test.js` lookup expecting a seeded `Reginald P` row; `getPersonalityById(910004)` returned `undefined`. All Affective Agency prompt, mood-framing, LLM, voice, and response-strategy behavior tests passed.

## Milestone 2: Persisted Contextual Appraisal

- No schema migration: appraisal is part of the existing `moodState` JSON and survives the per-user mood read/write path.
- Focused persistence command: `cd /workspaces/Voxis/backend && npx vitest run tests/moodModel.test.js` — 1 file, 5 passed, 0 failed.
- Affective mood command: `cd /workspaces/Voxis/backend && npx vitest run tests/moodEngine.test.js` — 1 file, 38 passed, 0 failed.
- Integrated command: `cd /workspaces/Voxis/backend && npx vitest run tests/moodEngine.test.js tests/moodModel.test.js tests/personaIdentity.test.js tests/llmService.test.js tests/voiceGuardrails.test.js tests/internalChatController.test.js tests/voiceTurn.test.js tests/responseStrategy.test.js` — 8 files, 133 passed, 1 failed. The sole failure is the Reginald DB lookup fixture described above.

## Milestone 3: Attention and Expressive Choice

- Implicit affect context directs the persona to examine available conversation, relevant memories, relationships, and goals for the stakes behind an appraisal; it prohibits invented evidence and encourages multiple interpretations when uncertain.
- Affect is explicitly context rather than a dialogue command. The persona chooses whether to express, ask, answer, hold, challenge, redirect, soften, revise, or leave the state unspoken.
- The mood prompt regression suite passed 38/38. Integrated affect, persistence, identity, LLM, voice, and response-strategy suites passed 133/134 across 8 files; the sole failure remains the Reginald DB lookup fixture.
- Attention currently operates over context already retrieved for the turn. Affect-driven memory retrieval/ranking is deferred until evidence shows it improves recall without distorting factual relevance.

## Milestone 4: Elapsed-Time Affect Dynamics

- Mood recovery, stress decay, idle grudge charge/cooldown, emotional drift, and singing-pressure fade use elapsed seconds rather than the number of handler or cognition-loop executions.
- Time is recorded as UTC ISO timestamps in existing mood JSON, with separate clocks for mood/stress (`affectUpdatedAt`), grudges (`grudgesUpdatedAt`), and drift (`driftUpdatedAt`). No SQLite schema migration is required.
- Mood recovery-curve settings represent the fraction of remaining distance recovered per 60 seconds. Stress decays by 0.02 per minute; idle grudge charge preserves the prior default cadence at 0.08 per 15 minutes; addressed-grudge cooldown is 0.15 per minute. Emotion drift continues to use its existing per-second rates; singing pressure decays exponentially at its prior 120-second reference interval.
- The backend uses `Date.now()`/UTC epoch time. On restart or after downtime, saved state catches up lazily at the next mood update or cognition idle tick; no background process runs while Voxis is stopped. Backward clock movement clamps elapsed time to zero, and elapsed intervals cap at one year.
- Existing signed-in mood rows use their `updatedAt` as a compatibility fallback when a domain timestamp is missing. Legacy anonymous mood JSON has no reliable prior update time, so it receives one reference interval once; subsequent writes persist dedicated timestamps.
- Focused command: `cd /workspaces/Voxis/backend && npx vitest run tests/affectClock.test.js tests/moodEngine.test.js tests/moodModel.test.js tests/turnMood.test.js` — 4 files, 54 passed, 0 failed.
- Integrated command: `cd /workspaces/Voxis/backend && npx vitest run tests/affectClock.test.js tests/moodEngine.test.js tests/moodModel.test.js tests/turnMood.test.js tests/cognitionLoopService.test.js tests/internalChatController.test.js tests/voiceTurn.test.js tests/llmService.test.js tests/voiceGuardrails.test.js tests/responseStrategy.test.js tests/personaIdentity.test.js` — 11 files, 155 passed, 1 failed. The only failure is the existing Reginald DB lookup fixture (`getPersonalityById(910004)` returns `undefined`).
- Frontend build: `cd /workspaces/Voxis && npm run build` — passed; existing Vite deprecation, `/voxis-config.js` module-script, and chunk-size warnings remain.

## Milestone 6: Persona SFX and Live Memory Parity

- Explicit and spontaneous SFX markers are authorized against each persona's configured `vocalMannerisms.sfxTags` allowlist. Unconfigured personas cannot gain burp behavior merely from an LLM cue; Rick retains only a narrow no-config burp compatibility fallback.
- Live-call `audio_segment` payloads carry `sfxTimeline`. The PlaybackAdapter schedules allowed events against the owned audio element's real playback clock and dispatches each event exactly once.
- Normal chat and live call share the persona-SFX allowlist policy; unknown cues do not silently default to burp.
- Internal live turns now use scoped raw recall for personal queries and write inferred user preferences after completed, non-vision turns. Persona/user memory retrieval remains under `(personalityId, userId)` scope.
- Verification: backend SFX allowlist tests 5/5; frontend SFX/live-call policy tests 37/37; combined backend memory/SFX suites 163/163; frontend production build passed.

Elapsed affect time is intentionally separate from **Temporal Awareness**: the latter will use a user-local timezone and soft day-period considerations, not affect-decay timing.

## Milestone 5: Temporal Awareness Foundation

- Added a pure resolver that derives the current timestamp from the server clock, validates a caller-provided IANA timezone, classifies local period/day/day phase, and returns bounded optional consideration biases.
- Default periods are configurable through the admin-managed `/settings/temporal-awareness` runtime setting. Invalid timezone values fall back to the configured zone; malformed or unordered period boundaries reset safely to defaults.
- Text chat, the Voxis Guide, and live-call requests send the browser's IANA timezone only. The backend creates the timestamp itself and injects the same soft Temporal Consideration into persona prompts.
- Time context is explicitly nonbinding and never infers sleep, work, availability, or desire to end a conversation. Local civil time is separate from UTC elapsed affect clocks.
- Focused command: `cd /workspaces/Voxis/backend && npx vitest run tests/temporalAwareness.test.js tests/settingsController.test.js` — 2 files, 18 passed, 0 failed.
- Backend integration command: `cd /workspaces/Voxis/backend && npx vitest run tests/temporalAwareness.test.js tests/settingsController.test.js tests/chatAuthorization.test.js tests/chatHistoryScope.test.js tests/internalChatController.test.js tests/voiceTurn.test.js tests/voiceDeliveryModel.test.js tests/llmService.test.js tests/voiceTurnStream.test.js tests/moodEngine.test.js tests/moodModel.test.js tests/turnMood.test.js tests/affectClock.test.js tests/cognitionLoopService.test.js tests/responseStrategy.test.js tests/personaIdentity.test.js` — 16 files, 202 passed, 1 failed. The only failure is the existing Reginald DB lookup fixture (`getPersonalityById(910004)` returns `undefined`).
- Frontend live-call command: `cd /workspaces/Voxis && node --test frontend/src/voice/live-call/__tests__/*.test.js` — 86 passed, 0 failed.
- Frontend build: `cd /workspaces/Voxis && npm run build` — passed in 1.86 seconds; existing Vite deprecation, `/voxis-config.js` module-script, and chunk-size warnings remain.

## Milestone 4: Elapsed-Time Affect Dynamics

- Recovery and idle affect changes are based on elapsed UTC seconds, not the number of user turns or cognition-loop executions.
- Mood/stress, grudge, and drift domains have independent persisted timestamps in the existing mood JSON. A cognition-loop grudge update cannot reset the mood or drift clock.
- The backend reads the host system clock with `Date.now()` and persists UTC ISO timestamps. On restart or after downtime, elapsed state catches up lazily on the next mood update or idle-grudge pass; no process runs in the background while Voxis is stopped.
- Recovery-curve values represent the fraction of remaining VAD distance recovered per 60 seconds. Stress decays by 0.02 per minute. Idle grudge charge accrues by 0.08 per 15 minutes; addressed-grudge cooldown is 0.15 per minute. Emotion-drift weights use actual elapsed seconds with their existing per-second rates; singing pressure decays exponentially at its previous 120-second reference interval.
- Per-turn reaction caps, signal-driven mood changes, and grudge reinforcement remain event-based. They are not scheduler decays.
- Existing signed-in mood rows fall back to their `updatedAt` when domain timestamps are absent. Legacy anonymous rows without a timestamp receive one reference interval once, then persist timestamps. Negative elapsed time is clamped to zero; elapsed deltas cap at one year. No SQLite migration was required.
- Focused command: `cd /workspaces/Voxis/backend && npx vitest run tests/affectClock.test.js tests/moodEngine.test.js tests/moodModel.test.js tests/turnMood.test.js` — 4 files, 54 passed, 0 failed.
- Integrated command: `cd /workspaces/Voxis/backend && npx vitest run tests/affectClock.test.js tests/moodEngine.test.js tests/moodModel.test.js tests/turnMood.test.js tests/cognitionLoopService.test.js tests/internalChatController.test.js tests/voiceTurn.test.js tests/llmService.test.js tests/voiceGuardrails.test.js tests/responseStrategy.test.js tests/personaIdentity.test.js` — 11 files, 155 passed, 1 failed. The only failure is the existing Reginald DB lookup fixture (`getPersonalityById(910004)` returns `undefined`).
- Frontend build: `cd /workspaces/Voxis && npm run build` — passed; existing Vite deprecation, `/voxis-config.js` module-script, and chunk-size warnings remain.