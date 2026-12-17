# ADR 0014: Vocabulary registries

- Status: Accepted
- Date: 2026-12-17
- Review findings: F20 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

Free-text fields like `semantic`, `standardFlow` and finding codes drifted (`csrf`, `csrfToken`, `anti-csrf`), which defeats querying.

## Decision

- Seeded registries in `registry/*.json` (semantics, standard flows, finding codes, credential, auth-scheme, control and client-trait types, context dimensions, sink types, technologies, encodings, computed functions), each with terms, descriptions and aliases.
- Unknown terms are **allowed**; the linter warns (`WASMS-L102`) and suggests a registered term when an alias matches.
- Extensions use an `x-` prefix and are never reported.

## Consequences

- Registries can grow in minor versions without breaking documents.
