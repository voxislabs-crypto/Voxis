# Project Atlas

**Status:** In progress
**Updated:** 2026-12-15T21:28:42.968Z
**Version:** 9

## Summary

Local-first project portfolio and roadmap desktop application. SQLite is authoritative; the app renders nested bubble maps, project stages, evidence, append-only history, and typed cross-project relationships, with authenticated local MCP access.

## Completion criteria

Atlas reliably manages the portfolio and nested work breakdowns, preserves auditable evidence/history, renders useful project and ecosystem views, and exposes the documented safe MCP interface.

## Work items

### Portfolio registry and project taxonomy

- **Type:** phase
- **Status:** In progress
- **Parent:** Project root
- **Acceptance criteria:** Define explicit scope-specific acceptance criteria and attach qualifying evidence before any Completed transition.

Stable project records, ownership boundaries, summaries, lifecycle criteria, and portfolio visibility.

### Separate Atlas HTTP MCP from Voxis sidecar port

- **Type:** task
- **Status:** In progress
- **Parent:** 45c412db-8ea8-449e-b9fc-ab5028d8dbe9
- **Acceptance criteria:** Fresh Atlas configuration and standalone HTTP MCP default to 8766; legacy saved 8765 config migrates to 8766 without losing settings; custom ports remain unchanged; automated tests and production build pass; local runtime listens on 8766 while Voxis sidecar listens on 8765.

Set Project Atlas local HTTP MCP default to port 8766 while reserving 8765 for the Voxis live-audio sidecar. Migrate legacy saved Atlas configuration from 8765 to 8766 while preserving enabled state, provider, and token; retain explicitly configured custom ports.

### Nested work breakdown and lifecycle

- **Type:** phase
- **Status:** In progress
- **Parent:** Project root
- **Acceptance criteria:** Define explicit scope-specific acceptance criteria and attach qualifying evidence before any Completed transition.

Phases, milestones, tasks, capabilities, parent-child hierarchy, acceptance criteria, and evidence-gated completion.

### Verify authenticated local MCP handshake on port 8766

- **Type:** task
- **Status:** In progress
- **Parent:** 45c412db-8ea8-449e-b9fc-ab5028d8dbe9
- **Acceptance criteria:** A request using Atlas's configured bearer token completes MCP initialization and a read tool call through the local HTTP listener; record the successful result as evidence.

Confirm the local Atlas desktop MCP client can authenticate against the HTTP MCP listener at 127.0.0.1:8766 and successfully execute a read operation through that listener. Distinguish this from the separately connected Atlas data integration.

### Ecosystem relationships and evidence

- **Type:** phase
- **Status:** In progress
- **Parent:** Project root
- **Acceptance criteria:** Define explicit scope-specific acceptance criteria and attach qualifying evidence before any Completed transition.

Directed dependencies, confirmed integrations, potential convergences, evidence records, and append-only history.

### Bubble visualization and layout

- **Type:** phase
- **Status:** In progress
- **Parent:** Project root
- **Acceptance criteria:** Define explicit scope-specific acceptance criteria and attach qualifying evidence before any Completed transition.

Portfolio/project views, progressive expansion, inspector, layout persistence, and generated exports.

### MCP integration and operational safety

- **Type:** phase
- **Status:** In progress
- **Parent:** Project root
- **Acceptance criteria:** Define explicit scope-specific acceptance criteria and attach qualifying evidence before any Completed transition.

Authenticated local MCP, idempotent writes, optimistic concurrency, provenance, and read-only repository discovery.
