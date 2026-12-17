# ADR 0005: References point from child to parent

- Status: Accepted
- Date: 2026-12-17
- Review findings: F6, R9 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

In 0.5 both parents and children listed each other (Application → Interfaces → Interactions, and back). Every edit had to touch two files, and the two sides drifted.

## Decision

- References point **from child to parent only**: Interaction `interfaceRef`, Interface `applicationRef` and `targetScopeRef`, Observation nested in its Interaction.
- Collections (an Interface's Interactions, a Shape's usages) are derived by indexing (`Graph` in `@wasms/core`). Any manifest is generated, never authored.
- One non-containment list is allowed: an Interface may name its **`applicableStateRefs`**, the States that should appear as authorization-matrix columns for it, so an admin-only API does not show customer States as untested.

## Consequences

- Data Model documents are gone; Entities point at the Application.
- The linter reports references that do not resolve (`WASMS-L002`).
