# ADR 0013: Shapes: short Kind names, dispatcher, inline by default

- Status: Accepted
- Date: 2026-12-17
- Review findings: F9, R3 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

0.5 Shapes referenced Kinds by URL, so ordinary validators could not check them, and every parameter needed its own Shape file.

## Decision

- Kinds use short names (`"kind": "uuid"`); encodings use registry terms (`"base64"`).
- A generated dispatcher, `schemas/kinds/shape.json`, validates any Shape (inline or standalone) in a standard Draft 2020-12 validator and gives editors autocomplete.
- Shapes are **inline by default**. Standalone Shapes are for reused domain types, cross-endpoint data-flow keys, Entity fields and `tracking: essential | secret` values. Editors offer "promote to shared Shape".

## Consequences

- `WASMS-L105` reports standalone Shapes nothing uses.
- `scripts/generate.mjs` regenerates the dispatcher, id patterns and catalog; CI fails if they are stale.
