# SFX Tag System Implementation Plan

> **Current implementation status — 2026-12-07**
>
> The tag-based SFX path is implemented and configurable per persona. The global context-aware SFX Director described in the current engineering discussion is a future orchestration upgrade, not an existing capability.

## Current control map

| Control | Stored field | Runtime effect |
|---|---|---|
| Available SFX | `vocalMannerisms.sfxTags` | Allowlist of sound tags this persona may emit |
| Trigger policy | `vocalMannerisms.sfxMode` | `contextual` waits for a model-authored cue; `random` enables automatic injection |
| Random trigger frequency | `vocalMannerisms.sfxFrequency` | Per-utterance probability for automatic injection; ignored in contextual mode |
| Random placement | `vocalMannerisms.sfxPlacement` | `start`, `end`, `random`, or `throughout`; applies to automatic injection |
| Minimum playback offset | `vocalMannerisms.sfxEarlyOffset` | Earliest permitted playback time after speech begins, in seconds |
| Sound effect volume | `voiceProfile.sfxVolume` | Per-persona playback gain, clamped to 0–1; applied to each SFX player |

**Voice Lab location:** Voice Config → Voice & Effects → Vocal Behavior & SFX. Sound Effect Volume is adjacent. Vocal behavior saves through the existing `PUT /personality/:id` update path; voice volume saves through the existing voice-profile endpoint.

## Runtime path and current limitations

1. `speechDirector.js` normalizes explicit cues and can inject automatic SFX for personas configured in random mode.
2. `ttsService.js` strips markers from spoken text and converts them into SFX timeline metadata.
3. `ChatWindow.jsx` schedules events against the generated audio playhead and plays one interrupting effect at a time.
4. The SFX player's `volume` is set from `voiceProfile.sfxVolume`.

Timing is currently approximate for text-authored markers (character position / sentence placement), not phoneme-aligned acoustic synchronization. The current volume setting is one gain value for all SFX belonging to a persona; it does not yet provide per-effect intensity or normalization. Mood and extracted prosody inform speech delivery, but a unified SFX director does not yet use them to select and place effects.

## Requirements for the next global SFX Director

- Preserve the persona allowlist and existing settings as the compatibility contract.
- Resolve semantic phrase/word anchors against actual TTS segment timing rather than treating character offsets as audio time.
- Use live mood, emotional intent, prosody, pauses, and cadence to score whether an effect belongs in a turn and where it should land.
- Add per-event intensity/gain while retaining a safe persona-level ceiling.
- Prevent SFX from masking speech; preserve one-at-a-time scheduling unless an explicit overlap policy allows otherwise.
- Keep persona-specific sound identity while sharing the same global orchestration and timing engine.
## Historical design notes (original plan; current status is documented above)
Replace hardcoded "rick" name check with a flexible tag-based SFX system that allows any persona to have burps, giggles, stutters, and other vocal effects that play synchronized with TTS audio.

## Architecture Changes

### 1. Personality Model Extension
Add `sfxTags` array to `vocalMannerisms`:
```javascript
vocalMannerisms: {
  frequency: 0.15,        // Overall frequency of vocal tics
  items: [],              // Legacy vocal mannerisms
  sfxTags: ["burp", "giggle"],  // NEW: SFX tags that trigger audio effects
  sfxFrequency: 0.25,     // NEW: Per-utterance chance (0-1)
  sfxPlacement: "random", // NEW: "start", "random", "end", "throughout"
}
```

### 2. SFX Catalog Extension
Extend `sfxCacheService.js` SFX_CATALOG:
```javascript
const SFX_CATALOG = {
  burp: { query: "belch burp", durationMin: 0.3, durationMax: 4.0 },
  giggle: { query: "giggle laugh chuckle", durationMin: 0.5, durationMax: 3.0 },
  stutter: { query: "stutter hesitation", durationMin: 0.2, durationMax: 1.0 },
  cough: { query: "cough clear throat", durationMin: 0.3, durationMax: 2.0 },
  sigh: { query: "sigh exhale", durationMin: 0.5, durationMax: 3.0 },
};
```

### 3. Enhanced Speech Director
Modify `speechDirector.js` to:
- Support `[SFX:tag]` markers at any position in text
- Return `sfxEvents` array with timing information:
  ```javascript
  sfxEvents: [
    { tag: "burp", position: "before", ms: 0 },
    { tag: "giggle", position: "after", wordIndex: 5 },
  ]
  ```

### 4. Synchronized Playback
Frontend changes in `ChatWindow.jsx`:
- Pre-fetch SFX audio buffers when TTS response received
- Use `AudioContext` to schedule SFX playback relative to TTS progress
- Support sentence-level timing: inject burps between sentences

## Original implementation phases (historical checklist; superseded by current status above)

### Phase 1: Database & Model (Backend)
- [ ] Add `sfxTags`, `sfxFrequency`, `sfxPlacement` to schema
- [ ] Update `normalizeRow` to parse these fields
- [ ] Migration script for existing personas (optional: retroactive tagging)

### Phase 2: Speech Director (Backend)
- [ ] Replace hardcoded "rick" check with tag-based system
- [ ] Add `[SFX:tag]` marker injection based on frequency/placement settings
- [ ] Return `sfxEvents` array with timing metadata

### Phase 3: TTS Service Integration (Backend)
- [ ] Parse `[SFX:tag]` markers in `prepareSpeechSynthesis`
- [ ] Return `sfxTimeline` with timing relative to speech segments
- [ ] HTTP header `X-Voxis-Tts-Sfx-Timeline` with JSON timing data

### Phase 4: Frontend Playback
- [ ] Preload SFX audio buffers when TTS requested
- [ ] Schedule SFX playback using `AudioContext.currentTime` relative to TTS
- [ ] Handle sentence-level injection points

### Phase 5: Persona Editor UI
- [ ] Add SFX Tags multi-select in PersonalityForm
- [ ] Frequency slider (0-100%)
- [ ] Placement dropdown (start/random/end/throughout)

## Migration Path

For existing Rick personas, add migration:
```javascript
function migratePersona(persona) {
  if (persona.name?.toLowerCase().includes('rick')) {
    return {
      ...persona,
      vocalMannerisms: {
        ...persona.vocalMannerisms,
        sfxTags: ['burp'],
        sfxFrequency: 0.28,
        sfxPlacement: 'start',
      }
    };
  }
  return persona;
}
```

## Benefits

1. **Flexibility**: Any persona can have any SFX combination
2. **Composability**: Multiple tags per persona (burp + giggle + stutter)
3. **Timing control**: Play at start, end, or randomly throughout speech
4. **Content-aware**: Frequency adjustable per persona
5. **Extensible**: Easy to add new SFX types to catalog