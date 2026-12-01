# Voxis Architecture Handoff

**Date:** November 3, 2026\
**Status:** Working brief; verify against the current local checkout
before implementation.\
**Purpose:** Portable context for continuing Voxis development across
coding agents and platforms.

## 1. Executive summary

Voxis is a persistent-persona platform, not one individual persona.
Personas have structured identity, traits, rules, goals, values, speech
style, voice configuration, memory, and evolving interactions with
users.

The current normal-chat and live-call paths are separate:

-   Normal chat uses `chatHandler()` and performs durable message
    persistence, memory retrieval, per-user mood progression, and
    asynchronous extraction.
-   Live calls use `voiceTurnHandler()` → `internalChatHandler()`. This
    path is deliberately low-side-effect and does not write normal chat
    history or advance mood.
-   The internal handler exists for legitimate orchestration use cases,
    including Council/sidecar fan-out, where intermediate turns should
    not pollute user conversation history.

Separate transports are reasonable. The lack of shared user-facing
continuity is not technically required. Voice reused a read-only
internal orchestration primitive without adding a durable conversation
commit path.

A more fundamental issue is inconsistent identity and data scoping. Some
state is user-scoped, some persona-scoped, some user-persona
relationship-scoped, and live-call history is currently session-local in
the browser. Raw chat history is retrieved by persona rather than
reliably by user/persona relationship. If multiple users can access one
persona, private conversational context may be exposed across users.

**Target principle: One persona. One relationship per user. One durable
conversation across interfaces. Multiple communication transports.**

This is a target direction, not a claim that the current schema already
supports it.

## 2. Product intent and non-negotiable requirements

### Voxis platform vs. personas

Voxis is the platform/orchestration layer through which distinct
personas can be created and interacted with. Do not conflate Voxis with
any one persona.

### Cross-interface continuity

A person should be able to move between typed chat and live voice with
the same persona without losing ongoing conversation or relationship
context. The interface must not determine which relationship the persona
remembers.

### Multiple people using the same persona

Different users must not receive each other's private conversational
context merely because they interact with the same persona. Trusted
identity, persona access, conversation ownership, and memory isolation
are foundational.

### Intentional Focus wake-word accessibility

**Focus**, including `hey focus` and bare `focus`, is an intentional
wake keyword. The owner has missing front teeth, which affects V
pronunciation; speech recognition may interpret "Voxis" as "Boxes."
"Focus" is easier to pronounce consistently and recognize, and is
personally meaningful, inspired by *The World Ends with You*.

Preserve Focus and all existing wake aliases. Do not remove Focus merely
because false activation is theoretically possible. Natural
pronunciation variation is an intentional accessibility/usability
requirement. False-positive behavior may be investigated or tuned
without discarding the intentional alias. Do not change wake-word
matching as part of continuity work unless separately authorized.

## 3. Current normal-chat lifecycle

The audited path is `POST /chat` → `chatHandler()` in
`backend/controllers/chatController.js`.

For authenticated normal turns, the handler currently: 1. Resolves
policy and user scope. 2. Loads the selected persona. 3. Retrieves
recent persisted `chat_messages`. 4. Retrieves persona memory and user
memory. 5. Loads/creates per-user mood for `(personalityId, userId)`. 6.
Advances VAD, emotional drift, state flaws, and preference effects;
persists mood. 7. Builds the prompt and calls the LLM. 8. Persists user
and assistant messages. 9. Runs asynchronous embedding, persona/user
memory extraction, and persona preference extraction. 10. Makes
persisted state available to later memory retrieval and background
cognition.

Audited references: `chatController.js` around lines 795, 805, 877,
1014, 1608, 1829; `chatModel.js` around lines 133--162; `moodModel.js`
around line 47 onward; `personalityModel.js` around line 343.

## 4. Current live-call lifecycle

Audited flow:

``` text
Browser live session
  → createLiveKitVoiceSession()
  → POST /api/internal/voice-turn
  → voiceTurnHandler()
  → internalChatHandler()
  → LLM
  → TTS
  → temporary in-memory audio URL
```

The browser session keeps a local history array capped at 40 messages.
Live call: - loads the selected persona; - receives caller-provided
session messages; - retrieves relevant persona memory; - reads stored
persona mood/baseline; - generates a response; - synthesizes speech and
returns temporary audio.

It does not currently receive trusted `userId` / `req.voxisUser` in the
reasoning path, retrieve user memory, load or advance per-user mood,
write normal durable chat history, run normal memory/preference
extraction, or directly feed live turns into background cognition.

The live transcript may appear in the React display log, but that is
presentation state, not durable backend continuity.

Audited references: - `backend/controllers/voiceTurnController.js`
around line 38. - `backend/controllers/internalChatController.js` around
lines 112--143. - `backend/services/livekitVoiceSession.js` around line
240. - `frontend/src/App.jsx` around lines 2027 and 2403. -
`backend/services/voiceAudioStore.js`.

## 5. Why the paths differ

`internalChatHandler()` is documented as a non-writing
internal/orchestration path. It supports sidecar and Council-style calls
where intermediate or fan-out turns should not become durable
user-facing history.

`voiceTurnHandler()` reused that primitive for a fast answer-plus-audio
path. Its source comment explicitly says it does not write chat history
or step mood; a test verifies the no-mood/no-memory-write behavior.

Conclusion: - The read-only internal orchestration boundary is
intentional. - The lack of durable cross-interface continuity in the
live-call product path is an incomplete integration, not a hard
technical requirement. - TTS does not require a separate conversation
record. - Do not merge `chatHandler()`, `voiceTurnHandler()`, and
`internalChatHandler()` wholesale. Share domain services instead.

References: `internalChatController.js` around line 112;
`voiceTurnController.js` around line 38;
`backend/tests/voiceTurn.test.js` around line 75.

## 6. Identity and data-scope findings

The audits found these scopes:

  -----------------------------------------------------------------------
  Data                                Audited scope
  ----------------------------------- -----------------------------------
  `personalities.ownerId`             Persona ownership

  `chat_messages`                     Stores `personalityId` and optional
                                      `userId`; normal history reads
                                      shown are persona-scoped

  `personality_memory`                Persona-scoped

  `user_memory`                       User-scoped

  `personality_user_mood`             User-persona relationship-scoped

  Live-call history                   Client-side session-local state
  -----------------------------------------------------------------------

### Identity is not end-to-end

Normal chat is authenticated and receives `req.voxisUser`, but audited
`chatHandler()` derives its operating user scope from request-body
`userId`. That ID drives policy, user-memory retrieval, and per-user
mood lookup. The authenticated user's display name is used in some
places, but not every identity-bearing operation uses the same trusted
identity source.

The persona is loaded by persona ID without an owner filter in the
audited chat path.

Live-call reasoning receives persona ID, transcript, and session
messages, but no trusted user identity. The internal handler does not
receive `req.voxisUser`, does not retrieve user memory or per-user mood,
and uses an empty `userName`. The live endpoint is guarded by internal
auth rather than normal user-auth middleware.

### History isolation concern

Audited `getRecentChatMessages(personalityId)` and
`getChatMessages(personalityId)` do not filter by user. Persona-memory
retrieval is persona-wide. If multiple users can reach the same persona,
raw recent chat context and persona-derived memories may be shared.
User-memory and per-user mood isolation do not prevent this.

### Keep these concepts distinct

1.  Persona identity and general persona knowledge.
2.  Authenticated user identity.
3.  User-persona relationship state (affect, familiarity, preferences).
4.  Conversation history with explicit ownership/access rules.
5.  User memory.
6.  Persona memory about an individual, if supported, must be explicitly
    user- or relationship-scoped rather than silently global.

## 7. Target architecture

### Preserve separate transports

Keep separate: - normal chat handler: typed input, chat UI, SSE,
debug/brain events, normal presentation; - live voice handler:
wake/session lifecycle, endpointing, interruption/barge-in, STT/TTS,
audio playback; - internal orchestration handler: read-only, bounded, no
durable user-conversation side effects by default.

### Introduce shared conversation-domain services

Both user-facing transports should use shared services for: - trusted
identity resolution and authorization; - persona access/ownership
checks; - conversation/session resolution; - recent conversation context
retrieval; - persona and user/relationship memory retrieval; -
per-user-per-persona affect state; - durable turn commit; - asynchronous
memory/preference extraction.

Shared domain services should not own microphone handling, SSE UI
rendering, wake-word matching, or audio playback.

### Conceptual flow

``` text
Chat transport ─────┐
                    ├─ Shared conversation core
Voice transport ────┘     ├─ trusted identity + persona authorization
                          ├─ conversation history/context
                          ├─ persona + user/relationship memory
                          ├─ relationship affect
                          ├─ response generation
                          └─ durable turn commit (idempotent)
                                      └─ async memory/preference extraction
```

Internal Council/sidecar calls retain their read-only path.

### Durable conversation model

The audited API does not show a clear explicit conversation ID; history
retrieval is persona-scoped. A target design should define: -
conversation ID and owner/scope; - persona ID and authenticated user
ID; - relationship scope; - transport marker (`chat` / `live_call`); -
stable session and turn IDs; - ordering and timestamps; - idempotency
for retries; - concurrent chat/voice behavior; - retention, deletion,
and authorization rules.

Do not migrate until the current schema, existing data, and
compatibility requirements have been re-inspected.

### Voice turn commit semantics

Do not persist merely because a transcript was heard or a request
started. Define: - how interrupted turns are represented; - whether a
user utterance is committed if generation fails; - whether the assistant
response is committed before or after successful synthesis/playback; -
what happens if playback fails after generation; - how retries are
deduplicated; - how concurrent chat and voice turns are ordered; -
whether interim transcripts are ever durable.

A durable turn record with explicit status and idempotency key may be
appropriate, but exact semantics require design and tests.

### Affect and memory

Both user-facing transports should update the same relationship state
under a consistent policy. Retries or partial/aborted turns must not
advance mood twice. Tie affect updates to committed turn identity or
otherwise make them idempotent.

Run memory and preference extraction asynchronously after durable
commit, not on the audio critical path. Keep persona-general memory
separate from user-specific/relationship-specific memory.

## 8. Earlier voice/STT audit

Two input paths were identified: 1. Normal dictation uses browser
`SpeechRecognition` / `webkitSpeechRecognition`, fills the composer, and
does not auto-submit. 2. Live call also uses browser recognition,
feeding the live-call wake/session state machine.

The audited microphone UI paths did not use the existing
`/stt/transcribe` endpoint.

An authenticated STT endpoint/service exists: - `sttController.js`
accepts base64 audio, MIME type, optional language. - `sttService.js`
posts multipart audio to an OpenAI-compatible `/audio/transcriptions`
endpoint. - Audited default configuration: `http://127.0.0.1:8000/v1`,
model `whisper-1`. - The audit did not find Faster-Whisper runtime
integration in the repository.

The owner reports Faster-Whisper is installed locally in Python 3.12;
this local environment was not established by the source audit.

Previously proposed staged plan: 1. Validate the existing STT contract
against the local Faster-Whisper server. 2. Add opt-in raw-audio capture
for normal dictation first. 3. Keep browser recognition as explicit
fallback. 4. Only later consider live-call STT substitution, with one
input provider per session to avoid duplicate turns. 5. Preserve Focus
and all existing wake aliases.

Do not let STT work distract from trusted identity and conversation
ownership.

## 9. Other existing architecture context

The prior inspection described a full-stack SQLite-backed
persistent-persona platform, including: - dynamic persona prompt
construction from identity, traits, rules, speech style, goals, values,
Big Five, mood, anchors, and related fields; - persona memory separate
from user memory; - VAD, social signal, hostility spikes, archetype
reaction matrices, momentum blending, EmotionFrame, per-user mood and
drift; - OpenAI-compatible providers and Ollama; - Council bridge; -
speech director separating speech text from
SFX/events/overlays/metadata; - OpenVoice/MeloTTS and Piper persistent
workers, plus configurable TTS routes; - frontend sentence playback
queue with lifecycle states, generation IDs, cancellation, stale-result
protection; - read-only source inspector and context packager with
provenance/untrusted-source handling; - background cognition loop.

Previously noted technical debt includes a large `chatController.js`,
configuration-sensitive voice routing, browser speech recognition as a
live input dependency, and anonymous shared mood fallback. Re-verify all
of this against the current working tree.

## 10. Priorities

**P0 --- Identity and isolation** - Use trusted authenticated identity
as source of user scope. - Do not trust arbitrary body user IDs for
authorization/private memory. - Enforce persona ownership/access checks
in every relevant conversation path. - Prevent cross-user history and
memory leakage. - Propagate trusted identity into live-call sessions.

**P1 --- Conversation ownership** - Define history ownership:
user-persona relationship, explicit conversation, or both. - Define
conversation IDs, concurrency, ordering, retention, deletion. - Avoid
global persona-only recent-history retrieval for private conversations.

**P2 --- Cross-interface continuity** - Share context retrieval and
durable turn recording. - Preserve distinct transports. - Define
idempotency, interruption, and failure semantics. - Ensure one committed
turn causes at most one affect update and extraction schedule.

**P3 --- Memory/cognition** - Make live turns eligible for correctly
scoped asynchronous extraction. - Keep user-specific facts isolated. -
Define persona-general vs relationship-memory rules. - Ensure cognition
respects scope.

**P4 --- STT modernization** - Validate Faster-Whisper against existing
STT service. - Add raw-audio capture deliberately. - Avoid simultaneous
browser/local STT for one utterance without deduplication.

## 11. Open questions before implementation

1.  What authentication middleware and trusted identity object are
    authoritative in the current checkout?
2.  Can a persona be shared with multiple users? What are access rules?
3.  Is conversation history owned by a user-persona relationship,
    explicit conversation, or both?
4.  Are persona memories a mixture of general knowledge and user-derived
    facts?
5.  What is the current schema/migration history for `chat_messages`,
    `personality_memory`, `user_memory`, and `personality_user_mood`?
6.  What is intended for anonymous users?
7.  Can one user have multiple simultaneous conversations with one
    persona?
8.  How should concurrent chat and live-call turns be ordered?
9.  What counts as a committed voice turn if interrupted or
    synthesis/playback fails?
10. Which cognition jobs consume chat-derived state, and how should they
    respect relationship boundaries?
11. What backfill/compatibility policy is needed for existing
    persona-scoped history?
12. Which latest local multi-person identity/memory changes alter these
    findings?

## 12. Safe workflow for any coding agent

This document is context, not authorization to edit code.

Unless the owner explicitly authorizes implementation: - work
read-only; - do not modify files, install dependencies, run migrations,
or change Git state; - preserve intentionally uncommitted assets and
local work; - inspect the current working tree, not only a remote
snapshot; - cite exact files/functions/line ranges for significant
conclusions; - label observed facts, inferences, recommendations, and
unknowns; - do not assume an existing design is correct merely because
it exists; - do not merge normal chat, live voice, and internal
orchestration handlers automatically; - preserve Focus and existing wake
aliases.

For implementation, work in small reviewable stages. Explain any
migration or destructive operation and wait for explicit approval.

## 13. Recommended final Codex task

**Verify and complete this architecture handoff against the current
local repository. Read-only only.**

1.  Inspect Git status and preserve local/uncommitted work.
2.  Re-check cited source files and line references.
3.  Inspect the most recent multi-person identity/memory changes;
    determine whether they post-date or alter the audited findings.
4.  Verify identity propagation, persona access control, chat-history
    scoping, memory scopes, mood scopes, and live-call authentication.
5.  Check for newer conversation IDs, user-scoped history, live-call
    identity, or durable voice turns.
6.  Mark each statement verified current, partially verified,
    stale/changed, inference, or unresolved.
7.  Correct source references and explain changed conclusions.
8.  Produce a concise target architecture and phased implementation
    plan, but do not modify the repository.
9.  Report Git status before and after, confirming no changes.

**Deliverable:** updated portable Markdown architecture handoff for
another coding agent.

## 14. Current verdict

The evidence supports a combination: - the internal no-side-effect
orchestration boundary is intentional and should remain; - live-call
lack of durable shared continuity is an incomplete integration; - the
larger issue is inconsistent identity, ownership, and data scoping; -
the most urgent concern is potential sharing of raw conversation history
and persona-derived memory across users who access the same persona; -
the long-term direction is shared conversation-domain services and
explicit relationship/conversation ownership, with separate chat, voice,
and internal-orchestration transports.

**North star: One persona. One relationship per user. One durable
conversation across interfaces. Multiple ways to communicate.**
