# ADR 0004: Versioning and compatibility

- Status: Accepted
- Date: 2026-12-17
- Review findings: F5, Q10 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

0.5 documents did not say which schema version they followed, and there was no compatibility policy.

## Decision

- Every document has a versioned `$schema` URL: `https://wasms.dev/schemas/0.6/<path>`. The validator requires the URL that matches the document's id prefix.
- WASMS stays 0.x and may break compatibility until **1.0, which marks the first real deployment**.
- From 1.0, semver applies: minor versions are additive only; a removal needs a deprecation in one minor release and a migration script in the next major.
- Each breaking release ships a migration (`wasms migrate` for 0.5 → 0.6) and a CHANGELOG entry.

## Consequences

- 0.6 is a deliberate clean break.
- The schema catalog (`schemas/wasms.json`) records the spec version and maps document types to schemas.
