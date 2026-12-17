# Merlin

**Status:** In progress
**Updated:** 2026-12-14T08:52:22.502Z
**Version:** 9

## Summary

Personal Oracle and personalized life-weather application with astrology/transit calculations, MBTI/personality fusion, Oracle chat, forecasting, voice, and account infrastructure. Long-term role in the Voxis ecosystem is to provide a specialized personal-context and guidance experience that can inform consented personalization of Voxis interactions. Current application and data stores remain separate; a read-only integration audit and adapter proposal must precede any code or schema changes.

## Completion criteria

The production Merlin application reliably delivers personalized natal/transit context, daily forecasts, Oracle conversation, and supported account flows.

## Work items

### Astrology and transit calculation engine

- **Type:** phase
- **Status:** In progress
- **Parent:** Project root
- **Acceptance criteria:** Define and satisfy explicit scope-specific acceptance criteria before marking this item Completed; attach implementation or verification evidence appropriate to the status.

Natal chart, ephemeris, transit calculations, aspects, and provenance.

### Personalized Oracle and conversation

- **Type:** phase
- **Status:** In progress
- **Parent:** Project root
- **Acceptance criteria:** Define and satisfy explicit scope-specific acceptance criteria before marking this item Completed; attach implementation or verification evidence appropriate to the status.

Oracle context assembly, chat, memory, personality fusion, and response generation.

### Weather, forecast, and Time Machine

- **Type:** phase
- **Status:** In progress
- **Parent:** Project root
- **Acceptance criteria:** Define and satisfy explicit scope-specific acceptance criteria before marking this item Completed; attach implementation or verification evidence appropriate to the status.

Daily personalized weather, forecast projections, timelines, and time-machine experience.

### Identity, dashboard, and account platform

- **Type:** phase
- **Status:** In progress
- **Parent:** Project root
- **Acceptance criteria:** Define and satisfy explicit scope-specific acceptance criteria before marking this item Completed; attach implementation or verification evidence appropriate to the status.

Profile, dashboard, authentication, subscription, and billing workflows.

### Voice and experience layer

- **Type:** phase
- **Status:** Planned
- **Parent:** Project root
- **Acceptance criteria:** Define and satisfy explicit scope-specific acceptance criteria before marking this item Completed; attach implementation or verification evidence appropriate to the status.

Voice integration, presentation, and user experience refinement.

### Voxis integration: read-only architecture audit and adapter plan

- **Type:** task
- **Status:** Planned
- **Parent:** Project root
- **Acceptance criteria:** Produce a read-only audit and proposed adapter contract; explicitly document that astrology/MBTI-derived interpretations are not clinical or objective measurements. No code or database changes before owner approval.

Define Merlin as a specialized personal-intelligence application that can provide consented user-context and interpretive signals to Voxis. Voxis remains the persona/runtime infrastructure; Merlin retains its domain-specific astrology, transit, MBTI fusion, Oracle, and product experience. Keep data stores separate initially.
