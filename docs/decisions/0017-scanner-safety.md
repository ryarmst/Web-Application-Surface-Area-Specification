# ADR 0017: Scanner safety

- Status: Accepted
- Date: 2026-12-17. Amended by [ADR 0027](0027-engagements.md): `excludes` means dangerous in any test; a test's scope is in its Engagement.
- Review findings: F15 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

Automated testing against a model needs to know what must not be touched.

## Decision

- Target Scopes have **`excludes`** (URL patterns that are out of scope).
- Interactions have a **`safety`** level (`safe`, `state-changing`, `destructive`, `external-side-effect`) and **`doNotFuzz`**.
- Parameters and Shapes carry **insertion hints** (reflected, injectable, sinks, do-not-fuzz).
- Workflows have a **`teardown`** section that always runs.

## Consequences

- `WASMS-L204` reports state-changing methods with no safety level.
