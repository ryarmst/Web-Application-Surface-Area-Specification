# ADR 0021: Navigation fields

- Status: Accepted
- Date: 2026-12-17. Amended by [ADR 0027](0027-engagements.md), which removed `reviewStatus`.
- Review findings: R8 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

A URL tree does not work for GraphQL or SOAP (one URL), and people mapping a large application need to track progress.

## Decision

- Interactions, Workflows and Shapes have an optional **`group`** (feature area), and all documents have **`tags`**.
- **`reviewStatus`**: `unreviewed`, `in-progress`, `reviewed`, `out-of-scope`.

## Consequences

- The editor can slice by feature area and mapping progress.
