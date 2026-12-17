# ADR 0007: Responses, outputs and dispositions

- Status: Accepted
- Date: 2026-12-17
- Review findings: F2, F10, R10, Q4 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

0.5 Observations recorded outputs but not what the response looked like, so nothing could tell an allowed response from a denied one, and field-level authorization (BOPLA, mass assignment) could not be expressed.

## Decision

- Each Observation may have a **`response`** block: status, content type, headers, body Shape, redirect location and a **`signature`** of Criteria that recognises this outcome. Interfaces may declare default signatures per disposition.
- **Outputs** are named extractions (`from: {location, path | name | regex}`) that feed Workflows and data flow. Whole bodies are described by `response`, never duplicated in outputs.
- **Dispositions** add `rate-limited`, `redirected`, `blocked` and `partial`.
- **`fieldAccess`** records field-level authorization: `response[]` entries `{path, observed: present | absent}` and `request[]` entries `{path, observed: accepted | ignored | rejected}`, as JSON Pointers against the existing Shapes. Shapes are never forked per role.
- A `blocked` or `rate-limited` Observation names the Control responsible in `controlRef`.

## Consequences

- `WASMS-L202` reports denied Observations with no signature anywhere.
- The authorization matrix (`wasms matrix`) reads dispositions per State.
