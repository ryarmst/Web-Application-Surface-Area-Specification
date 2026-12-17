# ADR 0009: Sessions, States, Contexts and authentication

- Status: Accepted
- Date: 2026-12-17
- Review findings: F3, F18, Q1, Q3, R2 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

0.5 States carried a static header built from a secret handle, which cannot express a login, a refresh, a CSRF token or OAuth. Conditions like tenant or MFA multiplied States.

## Decision

- **`State.establishedBy`** names a Workflow (and bindings) that creates the session; its outputs are available to the State's request inputs as `$session.<output>`.
- **`State.session`** records expiry, a refresh Workflow, re-authentication criteria (e.g. 401) and a logged-out signature.
- A State is the **actor** (Principal + session). Orthogonal conditions (tenant, MFA, feature flag, locale) are **Context** objects; Observations add them with `contextRefs`. In 0.6 Contexts are labels only and carry no request inputs.
- Preconditions can require Roles (`rolesAnyOf`) and Contexts (`contextsAllOf`) as well as States.
- An **AuthScheme** describes how authentication works: type, `sessionIdentifiers` (where the session value travels, so importers can attribute traffic to Principals by hashed value), login Workflow, and OAuth 2.0 metadata (issuer, endpoints, client, grants, scopes, PKCE).

## Consequences

- `WASMS-L013` checks `$session` references against the establishing Workflow's outputs.
- The OAuth example models authorization code + PKCE end to end.
