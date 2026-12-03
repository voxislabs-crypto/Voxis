# Voxis Persona Pipeline Divergence Audit

**Date:** 2026-11-30
**Scope:** Standard Chat (Pipeline A) vs Live Call (Pipeline B) persona execution paths
**Mode:** Analysis only — no code changes, no commits, no branch operations
**Repository:** `X:\Voxis`

---

## 1. Architecture Overview

### Pipeline A — Standard Chat (rich, text-first)

```
User message (ChatWindow)
  → App.handleSendMessage(message, visionFrames)
  → POST /chat (authFetch)
  → backend/controllers/chatController.js :: chatHandler(req,res,next)
      - auth actor, policy context (mode), vision frame validation
      - load personality, mood, history (DB, 10 msgs)
      - stepAndPersistTurnMood (mood + drift + prefs)
      - singing trigger, voice adjustments
      - memory retrieval (personality + user + raw history)
      - user context turn
      - response strategy
      - buildPersonaPromptPackage (base persona prompt)
      - augment: policy, scientist, user memory, persona prefs, user emotional, web search, reconditioning anchor, mood fragment, residual continuity, micro-variation, singing, raw history, vision context
      - LLM generate (generateReplyWithRecovery, streaming or non-streaming)
      - memory extraction (personality + user + preferences) in setImmediate
      - persist chat messages to DB
      - return reply + debug + voiceAdjustments
  → ChatWindow renders text; optional TTS via separate /tts call
```

### Pipeline B — Live Call (lean, audio-first, latency-optimized)

```
Microphone audio → STT (browser) → transcript
  → phoneBrainAdapter.executeVoiceTurn({ transcript, messages, turnId })
  → POST /voice-turn (stream:true)
  → backend/controllers/voiceTurnController.js :: voiceTurnHandler
      - normalize transcript, build chatBody
      - internalChatHandler (advanceMood:true)  [or prepareInternalChatTurn + runProgressiveSpeechTurn for streaming]
        - prepareInternalChatTurn(body):
            - getPersonalityById
            - normalize messages (client-provided, up to 40)
            - getRelevantPersonalityMemory (limit 5)
            - resolveMood, advanceTurnMood (mood + prefs + drift)
            - runUserContextTurn
            - classifyResponseStrategy
            - buildPersonaPromptPackage (base persona prompt)
            - buildInternalChatMessages: [system prompt, extraContext, moodFragment, ...messages]
            - returns prepared turn (no policy, no web search, no vision, no reconditioning, etc.)
        - generateChatCompletionWithMeta(llmMessages, generationOptions)  [non-streaming path]
            OR runProgressiveSpeechTurn (streaming: sentence segmentation → TTS per segment)
        - persistAdvancedChatTurn (writes user+assistant rows, memory extraction)
      - TTS: generateSpeechAudio(personality, text, voiceProfile)
      - storeVoiceAudio → audioUrl
  → NDJSON stream: audio segments + turn_complete
  → frontend: PlaybackAdapter plays audio; transcript shown in chat
```

### Convergence / Divergence Points

```
        ┌─────────────────────────────────────────────────────┐
        │  SHARED: getPersonalityById, buildPersonaPromptPackage│
        │  (base persona identity prompt)                      │
        └──────────────────────┬──────────────────────────────┘
                               │
        ┌──────────────────────┴──────────────────────┐
        │                                             │
   ┌────┴────┐                                 ┌────┴────┐
   │ PIPELINE A (Standard Chat)                 │ PIPELINE B (Live Call)
   │ chatController.chatHandler                 │ voiceTurnController.voiceTurnHandler
   │                                            │
   │ + policy context (mode, kids safety)       │ - no policy/mode
   │ + scientist contract                       │
   │ + user memory (getRelevantUserMemory)      │ - no user memory retrieval
   │ + persona preferences section              │ - no persona prefs injection
   │ + user emotional profile                   │
   │ + web search (optional)                    │ - no web search
   │ + reconditioning anchor                    │
   │ + residual continuity                      │
   │ + micro-variation                          │
   │ + singing instruction                      │
   │ + raw history retrieval (personal queries)  │
   │ + mood fragment                            │ + mood fragment (same)
   │ + vision context (NEW)                     │ - no vision support
   │ + memory write (personality+user+prefs)     │ + memory write (personality only)
   │                                            │
   │ History: DB (10 msgs)                      │ History: client-passed (≤40)
   │ Mood: stepAndPersistTurnMood (direct)       │ Mood: advanceTurnMood (wrapper)
   │ Model: LLM_MODEL (default 0.85)            │ Model: LLM_MODEL (default 0.85)
   │ TTS: separate, on-demand                  │ TTS: inline, sentence-streamed
   └────────────────────────────────────────────┘
```

---

## 2. Detailed Call-Path Traces

### Pipeline A — Standard Chat

| Step | File | Function / Location |
|---|---|---|
| Entry | `backend/controllers/chatController.js` | `chatHandler(req, res, next)` (line ~890) |
| Auth | `backend/gatekeeper/authorization.js` | `getAuthenticatedActor(req)` |
| Policy | `backend/services/policyService.js` | `resolvePolicyContext({ userId, requestedMode })` |
| Personality load | `backend/models/personalityModel.js` | `getPersonalityById(personalityId)` |
| Mood baseline | `backend/controllers/chatController.js` | `moodFromLabel`, `loadTurnMood`-equivalent inline |
| History | `backend/models/chatModel.js` | `getRecentChatMessages(recordPersonalityId, 10)` |
| Persona preferences | `backend/models/preferencesModel.js` | `getPersonaPreferences(personalityId)` |
| Preference match | `backend/services/preferencesService.js` | `matchPreferencesInMessage`, `computePreferenceMoodDelta` |
| Mood step | `backend/services/turnMood.js` | `stepAndPersistTurnMood(...)` |
| User context | `backend/services/userContextTurn.js` | `runUserContextTurn(...)` |
| Memory retrieval | `backend/models/memoryModel.js` | `getRelevantPersonalityMemory(personalityId, message, 5)` |
| User memory | `backend/models/userMemoryModel.js` | `getRelevantUserMemory(policy.userId, message, 4)` |
| Raw history | `backend/models/chatModel.js` | `searchRawChatHistory(personalityId, message, 3)` (personal queries only) |
| Response strategy | `backend/services/responseStrategy.js` | `classifyResponseStrategy(...)` |
| Prompt package | `backend/services/llmService.js` | `buildPersonaPromptPackage(personality, memoryFacts, message, options)` |
| System prompt assembly | `backend/controllers/chatController.js` | pushes: policy, scientist contract, user memory, persona prefs, user emotional, web search, reconditioning anchor, mood fragment, residual note, micro-variation, singing instruction, raw history, vision context |
| Web search (optional) | `backend/services/webSearchService.js` | `searchWeb(message)` |
| LLM invocation | `backend/services/llmService.js` | `generateChatCompletion` / `generateChatCompletionStream` via `generateReplyWithRecovery` |
| Memory write (personality) | `backend/services/personalityMemoryWrite.js` | `writeExtractedPersonalityMemories(...)` (setImmediate) |
| Memory write (user) | `backend/models/userMemoryModel.js` | `extractUserMemoriesFromMessage` + `upsertUserMemoryWithEmbedding` |
| Preference write | `backend/services/preferencesService.js` | `extractPersonaPreferencesFromConversation` |
| Persistence | `backend/models/chatModel.js` | `createChatMessage` (user + assistant rows) |
| TTS (separate) | `backend/services/ttsService.js` | triggered by frontend `/personality/:id/tts` (not in chat turn) |
| Output | `frontend/src/components/ChatWindow.jsx` | renders text; optional TTS playback |

### Pipeline B — Live Call

| Step | File | Function / Location |
|---|---|---|
| Entry (frontend) | `frontend/src/voice/live-call/VoiceSessionCoordinator.js` | orchestrates capture → brain adapter |
| Brain adapter | `frontend/src/voice/live-call/phoneBrainAdapter.js` | `createPhoneBrainAdapter` → `executeVoiceTurn({ transcript, messages, turnId })` → POST `/voice-turn` (stream:true) |
| Entry (backend) | `backend/controllers/voiceTurnController.js` | `voiceTurnHandler` (or `handleStreamingVoiceTurn` for stream) |
| Transcript normalize | `voiceTurnController.js` | `normalizeTranscript` |
| Message assembly | `voiceTurnController.js` | `messagesForTurn(body, transcript)` |
| Internal chat | `backend/controllers/internalChatController.js` | `internalChatHandler` (non-streaming) or `prepareInternalChatTurn` + `runProgressiveSpeechTurn` (streaming) |
| Personality load | `backend/models/personalityModel.js` | `getPersonalityById(personalityId)` |
| Memory retrieval | `backend/models/memoryModel.js` | `getRelevantPersonalityMemory(personalityId, queryText, 5)` |
| Mood | `backend/services/turnMood.js` | `advanceTurnMood({ personality, userId, message, recentMessages })` → `stepAndPersistTurnMood` |
| User context | `backend/services/userContextTurn.js` | `runUserContextTurn(...)` |
| Response strategy | `backend/services/responseStrategy.js` | `classifyResponseStrategy(...)` |
| Prompt package | `backend/services/llmService.js` | `buildPersonaPromptPackage(personality, memoryFacts, queryText, promptOptions)` |
| Message assembly | `internalChatController.js` | `buildInternalChatMessages({ prompt, extraContext, moodFragment, messages })` → `[system prompt, extraContext?, moodFragment?, ...messages]` |
| LLM invocation | `backend/services/llmService.js` | `generateChatCompletionWithMeta` (non-stream) or `generateChatCompletionStreamWithMeta` (streaming) |
| Memory write | `backend/controllers/internalChatController.js` | `persistAdvancedChatTurn` → `writeExtractedPersonalityMemories` (setImmediate) |
| Chat persistence | `backend/models/chatModel.js` | `createChatMessage` (user + assistant rows) in `persistAdvancedChatTurn` |
| TTS | `backend/services/ttsService.js` | `generateSpeechAudio({ personality, text, voiceProfile, userId })` |
| Audio store | `backend/services/voiceAudioStore.js` | `storeVoiceAudio` |
| Output | `voiceTurnController.js` | JSON `{ text, audioUrl, ... }` or NDJSON stream of audio segments |
| Frontend playback | `frontend/src/voice/live-call/PlaybackAdapter.js` | plays audio; transcript shown in chat via `onUserTurn` |

---

## 3. Side-by-Side Comparison

| Dimension | Standard Chat (A) | Live Call (B) | Divergence |
|---|---|---|---|
| Entry point | `chatController.chatHandler` | `voiceTurnController.voiceTurnHandler` | Separate controllers |
| Persona loading | `getPersonalityById` | `getPersonalityById` | **Same** |
| Base system prompt | `buildPersonaPromptPackage` | `buildPersonaPromptPackage` | **Same builder** |
| Policy / mode | `resolvePolicyContext` (mode, kids safety, scientist structure) | None — no policy context | **Divergent** — live call has no mode policy, no kids safety redirect, no scientist structure |
| Scientist contract | `buildScientistEvidencePrompt` | None | **Divergent** |
| Web search | Optional (`searchWeb`) | None | **Divergent** |
| Persona preferences injection | `buildPersonaPreferencesPromptSection` (what persona loves/hates) | None | **Divergent** — prefs reinforced but not surfaced in prompt |
| User emotional profile | `buildUserEmotionalProfileSection` | None | **Divergent** |
| User memory retrieval | `getRelevantUserMemory(userId, message, 4)` | None | **Divergent** — live call lacks user-specific memory |
| Raw history retrieval (personal queries) | `searchRawChatHistory` | None | **Divergent** |
| Reconditioning anchor | every N turns | None | **Divergent** |
| Residual continuity | `resolveResidualNote`, `assessResidualContinuity` | None | **Divergent** |
| Micro-variation | `sampleMicroVariation` | None | **Divergent** |
| Singing instruction | `buildSingingInstruction` | None | **Divergent** |
| Mood fragment | Injected (late system msg) | Injected (moodFragment) | **Equivalent** |
| Residual/mood context | moodToPromptFragment | moodToPromptFragment | **Equivalent** |
| User context turn | `runUserContextTurn` | `runUserContextTurn` | **Equivalent** |
| Response strategy | `classifyResponseStrategy` | `classifyResponseStrategy` | **Equivalent** |
| Memory retrieval (personality) | `getRelevantPersonalityMemory(limit 5)` | `getRelevantPersonalityMemory(limit 5)` | **Equivalent** |
| Conversation history source | DB (`getRecentChatMessages`, 10 msgs) | Client-passed (`body.messages`, up to 40) | **Divergent** — different source and length |
| Mood stepping | `stepAndPersistTurnMood` (direct) | `advanceTurnMood` (wrapper → stepAndPersistTurnMood) | **Equivalent math**, different code path; advanceTurnMood adds preference matching/reinforcement internally |
| Memory write (personality) | `writeExtractedPersonalityMemories` (setImmediate) | `writeExtractedPersonalityMemories` (setImmediate in persistAdvancedChatTurn) | **Equivalent** |
| Memory write (user) | `extractUserMemoriesFromMessage` + upsert | None | **Divergent** — live call does not learn user memories |
| Preference extraction | `extractPersonaPreferencesFromConversation` (setImmediate) | None | **Divergent** — live call does not extract persona preferences |
| Backfill embeddings | `backfillMissingMemoryEmbeddings` | None | **Divergent** (minor) |
| Vision context | Supported (frames → multimodal) | None (no visionFrames in chatBody) | **Divergent** — live call cannot "see" |
| Model / temperature | `LLM_MODEL`, default 0.85 | `LLM_MODEL`, default 0.85 (normalizeTemperature) | **Equivalent** |
| maxTokens | `responseStrategy.maxTokensHint` | `responseStrategy.maxTokensHint` | **Equivalent** |
| TTS | Separate, on-demand (`/personality/:id/tts`) | Inline, sentence-streamed (`generateSpeechAudio`) | **Architecturally different** |
| Streaming | SSE token stream (optional) | NDJSON audio segments | **Different transport** |
| Latency optimization | Full prompt (rich) | Leaner prompt (subset) | **Intentional for latency** |
| Kids safety | `detectKidsUnsafeInput` redirect | None | **Divergent** — live call bypasses kids safety |
| Scientist structure | `shouldEnforceScientistStructure` | None | **Divergent** |
| Web search | Optional | None | **Divergent** |

---

## 4. Shared Components

- `getPersonalityById` (personalityModel)
- `buildPersonaPromptPackage` (llmService) — base identity prompt
- `moodToPromptFragment` (moodEngine)
- `runUserContextTurn` (userContextTurn)
- `classifyResponseStrategy` (responseStrategy)
- `getRelevantPersonalityMemory` (memoryModel)
- `generateChatCompletion` / `generateChatCompletionWithMeta` / stream variants (llmService)
- `stepMoodDetailed` (moodEngine) via stepAndPersistTurnMood / advanceTurnMood
- `createChatMessage` (chatModel) for persistence
- `writeExtractedPersonalityMemories` (personalityMemoryWrite)

---

## 5. Separate Components

**Standard chat only:** policyService, modeResponseService (scientist), webSearchService, preferencesService (injection + extraction), userMemoryService (retrieval + extraction), residualContinuity, microVariation (expressionSampler), singingEngine, raw history retrieval, visionInputService + VisionCapture, reconditioning logic, backfill embeddings.

**Live call only:** voiceTurnController, internalChatController (prepareInternalChatTurn, persistAdvancedChatTurn, buildInternalChatMessages), voiceTurnStream (runProgressiveSpeechTurn, sentence segmentation), speechSegmenter, voiceAudioStore, ttsService (generateSpeechAudio), phoneBrainAdapter, VoiceSessionCoordinator, PlaybackAdapter, CaptureAdapter, sidecarCapture.

---

## 6. Differences in Prompt/Context Construction

Standard chat assembles a **rich, multi-section prompt**: identity (buildPersonaPromptPackage) + policy + scientist contract + user memory + persona prefs + user emotional profile + web search + reconditioning anchor + mood fragment + residual note + micro-variation + singing instruction + raw history + (vision context if frames). 

Live call assembles a **lean prompt**: identity (buildPersonaPromptPackage) + extraContext (optional) + moodFragment + messages. It omits policy, scientist, user memory, persona prefs, user emotional, web search, reconditioning, residual, micro-variation, singing, raw history, vision.

**Consequence:** The same persona in a live call operates with a thinner context — less memory, no preference surfacing, no residual/micro-variation/singing cues, no web search, no vision. This is the primary source of behavioral divergence. It is partly intentional (latency) and partly a gap (memory/prefs/user memory not surfaced).

---

## 7. Differences in Memory and Persona Loading

- **Persona loading:** identical (`getPersonalityById`).
- **Memory retrieval:** both retrieve personality memory (limit 5); standard chat also retrieves user memory (limit 4) and raw history; live call does not.
- **Mood:** both step mood via `stepMoodDetailed`; standard uses `stepAndPersistTurnMood` directly with preference delta; live uses `advanceTurnMood` wrapper which also matches/reinforces preferences. Functionally similar but code paths differ.
- **Memory learning:** standard extracts personality + user + preferences; live call extracts personality only. So live call learns less from turns.
- **History:** standard loads 10 from DB; live uses client-held up to 40. Divergence in context length and source of truth.

---

## 8. Provider/Model Differences

- Both use `LLM_MODEL` env (default) and default temperature 0.85. No model divergence.
- Standard chat may use `generateChatCompletionStream` (SSE) when streaming; live call uses `generateChatCompletionWithMeta` / `generateChatCompletionStreamWithMeta`. Same provider, different streaming transport.
- TTS: live call uses `generateSpeechAudio` (persona voice profile); standard chat has no TTS in-turn (frontend TTS separate, on-demand).

---

## 9. TTS and Latency-Related Architectural Differences

- Live call is **audio-first**: reply is spoken sentence-by-sentence via `runProgressiveSpeechTurn` (speech segmenter → TTS per segment → NDJSON audio stream). Latency optimization drives the leaner prompt.
- Standard chat is **text-first**: full reply generated, then optional TTS via separate endpoint.
- Reply length: both use `classifyResponseStrategy` → `maxTokensHint`. But live call's leaner prompt + sentence segmentation favors shorter, speakable replies.
- The leaner prompt in live call is an intentional latency tradeoff but reduces persona fidelity (no prefs, no residual, no micro-variation, no singing, no raw history, no vision).

---

## 10. Vision / Capability Discrepancies

- Standard chat (after recent adoption) supports `visionFrames` (multimodal LLM content) and injects "LIVE VISION CONTEXT" system prompt.
- Live call has **no vision support**: `chatBody` does not include `visionFrames`; `internalChatController` does not handle vision; no vision context in prompt.
- **No explicit "cannot see" instruction exists anywhere** (grep confirmed). The persona in live call simply never receives visual context. If the persona claims it cannot see, that's from model training, not a prompt declaration.
- Capability declaration divergence is **not** present in prompts; the gap is in context availability.

---

## 11. Evidence-Backed Explanation of Persona Divergence

The same persona behaves differently across chat and live call because:

1. **Prompt thickness:** Standard chat injects ~10 additional context sections (policy, scientist, user memory, persona prefs, user emotional, web search, reconditioning, residual, micro-variation, singing, raw history, vision) that live call omits. The persona's identity is the same base, but its operating context is far richer in chat.
2. **Memory learning asymmetry:** Standard chat extracts personality memories, user memories, and persona preferences per turn. Live call extracts personality memories only. Over time, the persona's learned state diverges.
3. **History source/length:** Standard uses 10 DB messages; live uses up to 40 client-held messages. Different context windows.
4. **Mode/policy:** Standard enforces mode (scientist, kids safety, etc.); live call has no policy context. A persona in kids mode via chat gets safety redirects; in live call it does not.
5. **Vision availability:** Standard can receive webcam frames; live call cannot. (No contradictory declaration, but a real capability gap.)
6. **Latency-driven leanness:** Live call intentionally uses a thinner prompt for speed, which reduces persona fidelity cues (residual, micro-variation, singing).
7. **TTS/audio path:** Live call replies are spoken; reply-length strategy and sentence segmentation favor spoken-appropriate output. Standard chat is text-first.

**Confirmed (not hypothesis):** All of the above are directly evidenced by reading `chatController.js` and `internalChatController.js` / `voiceTurnController.js`.

---

## 12. Recommended Architectural Improvements

1. **Unify prompt augmentation:** Extract a shared "persona turn context builder" used by both pipelines, with optional sections (policy, vision, web search, etc.) gated by capability/latency budget. Live call can opt out of heavy sections but should at least include persona prefs, user memory, and residual/micro-variation where feasible.
2. **Unify mood stepping:** Use one code path (`stepAndPersistTurnMood` or `advanceTurnMood`) consistently; avoid two wrappers.
3. **Unify memory learning:** Live call should also extract user memories and persona preferences (currently only personality memories).
4. **Add policy context to live call** (at least kids safety redirect) — currently bypassed.
5. **Add vision support to live call** if camera frames are to be available during calls (pass `visionFrames` through `chatBody`).
6. **Align history source:** Either persist live-call history to DB and load from DB in internal chat (like standard), or document the client-held history as intentional.
7. **Capability declarations:** If vision is to be available in live call, ensure no contradictory "cannot see" instructions (none currently exist, but keep it that way).

---

## 13. Proposed Unified Persona-Core Architecture (justified)

A shared `buildPersonaTurnContext(personality, { message, history, userId, mode, visionFrames, ... })` that returns `{ systemPrompt, messages, memoryFacts, moodState, ... }`, consumed by both `chatHandler` and `prepareInternalChatTurn`, with a `latencyBudget` flag controlling optional heavy sections (web search, raw history, residual, micro-variation, singing, vision). This keeps identity instructions identical and makes divergence explicit and configurable rather than accidental.

Justified because: the base prompt builder is already shared (`buildPersonaPromptPackage`); the divergence is in the surrounding augmentation, which is duplicated/ad-hoc in each pipeline.

---

## 14. Risks and Dependencies of Proposed Changes

- **Latency:** Adding heavy sections to live call may increase latency; needs budget gating and measurement.
- **Memory extraction in live call:** already runs in `persistAdvancedChatTurn`; adding user/pref extraction is additive but increases post-turn work.
- **Policy in live call:** kids safety redirect changes reply behavior; needs testing.
- **History alignment:** changing history source affects conversation continuity; needs migration care.
- **Vision in live call:** requires frontend to pass frames through `chatBody` and backend to validate; larger payloads.
- **Testing:** both pipelines need regression coverage; current test suite covers standard chat more than live call.

---

## Diagram (concise)

```
                    ┌──────────────────────────────┐
                    │  getPersonalityById (SHARED)  │
                    │  buildPersonaPromptPackage    │
                    └──────────────┬───────────────┘
                                   │
            ┌──────────────────────┴──────────────────────┐
            │                                             │
   ┌────────┴────────┐                           ┌───────┴────────┐
   │ PIPELINE A      │                           │ PIPELINE B     │
   │ Standard Chat   │                           │ Live Call      │
   │                 │                           │                │
   │ + policy/mode   │                           │ (no policy)    │
   │ + scientist     │                           │                │
   │ + user memory   │                           │                │
   │ + persona prefs │                           │                │
   │ + user emotion  │                           │                │
   │ + web search    │                           │                │
   │ + recondition   │                           │                │
   │ + residual      │                           │                │
   │ + micro-variation│                          │                │
   │ + singing       │                           │                │
   │ + raw history   │                           │                │
   │ + vision        │                           │ (no vision)    │
   │                 │                           │                │
   │ history: DB(10) │                           │ history: client(≤40)│
   │ mood: stepAndPersist │                     │ mood: advanceTurnMood │
   │ memory write: 3 kinds│                      │ memory write: 1 kind │
   │ TTS: separate   │                           │ TTS: inline/streamed│
   └─────────────────┘                           └────────────────┘
```

---

## Evidence references

- `backend/controllers/chatController.js` (chatHandler, lines ~890-2225): full prompt assembly, memory writes, policy, vision.
- `backend/controllers/internalChatController.js` (prepareInternalChatTurn, internalChatHandler, persistAdvancedChatTurn): leaner prompt assembly.
- `backend/controllers/voiceTurnController.js` (voiceTurnHandler, handleStreamingVoiceTurn): transcript normalization, TTS, audio store.
- `backend/services/turnMood.js` (stepAndPersistTurnMood, advanceTurnMood).
- `backend/services/llmService.js` (buildPersonaPromptPackage, generateChatCompletion*).
- `backend/services/responseStrategy.js` (classifyResponseStrategy).
- `backend/services/userContextTurn.js` (runUserContextTurn).
- `frontend/src/voice/live-call/phoneBrainAdapter.js` (executeVoiceTurn).
- `frontend/src/voice/live-call/VoiceSessionCoordinator.js` (history management, lines ~361, 525-570).
- `backend/prompts/voxisSystemPrompt.js` (voxisPersonaShapingBlock, buildVoxisPrompt — guide only, not persona chat).

---

*End of audit document. Analysis only — no code changes, no commits, no branch operations performed.*
