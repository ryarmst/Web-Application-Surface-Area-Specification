# ADR 0012: Structural schemas and tiered lint

- Status: Accepted
- Date: 2026-12-17
- Review findings: F19, F21, R7 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

0.5 schemas required descriptions and complete objects, so raw imports and drafts could not be saved, while real consistency problems (dangling references, duplicate endpoints) went unchecked.

## Decision

- **Schemas check structure only.** A document needs its id, `$schema`, parent reference, `name`, provenance and discriminator (`protocol`, `kind`, `type`).
- The **linter** reports everything else at three readiness levels: **error** (the graph is broken), **mapped** (usable but incomplete for people) and **scan-ready** (what automated testing still needs).
- The JSON Schemas plus [docs/lint-rules.md](../lint-rules.md) (rule ids `WASMS-Lnnn`) are the contract; `@wasms/core` is the reference implementation.

## Consequences

- `wasms lint --level error|mapped|scan-ready`; only errors fail the command.
