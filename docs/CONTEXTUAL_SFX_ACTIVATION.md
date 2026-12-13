# Persona-scoped contextual SFX activation

Contextual SFX remains disabled by default. The process-level mode flag alone must not activate semantic cue insertion for every persona.

To enable a controlled pilot, configure both variables in the backend runtime:

- `VOXIS_SFX_ORCHESTRATOR_MODE=contextual`
- `VOXIS_SFX_CONTEXTUAL_PERSONALITY_IDS=24`

The allowlist is a comma-separated list of positive personality IDs. A persona is eligible only when its numeric `id` is present in that list. If the mode is contextual but the persona is not allowlisted (or the allowlist is missing/invalid), its effective mode is `shadow`. Existing `legacy` and `shadow` modes are unchanged.

Current database identity check (Dec 11, 2026):

- Dark Ara: ID `24` — intended pilot.
- Dark Ara Temp: ID `910435` — not allowlisted; remains in shadow mode.

## Local pilot status — Dec 11, 2026

The local `backend/.env` now has the two settings above. The Voxis backend was restarted on `127.0.0.1:3101`; its `/health` endpoint returns HTTP 200. The frontend at `localhost:3100` also returns HTTP 200. A runtime smoke check loaded the actual `.env` and confirmed ID `24` resolves to `contextual` with cue application enabled, while ID `910435` resolves to `shadow` with cue application disabled.

No production deployment or remote environment change was made. The live-call trial is now ready for a manual session with Dark Ara (ID 24).
