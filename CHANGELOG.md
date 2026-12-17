# Changelog

WASMS stays at 0.x, and may break compatibility, until 1.0, which marks the first real deployment. From 1.0 on, minor versions are additive only, and a removal needs a deprecation in one minor version and a migration script in the next major ([ADR 0004](docs/decisions/0004-versioning.md)).

## 0.6.0 (unreleased)

A clean break from 0.5. `wasms migrate` converts 0.5 graphs ([docs/migration-0.5.md](docs/migration-0.5.md)). The reasons for each change are recorded in [docs/decisions/](docs/decisions/).

### Structure
- Identifiers are type-prefixed ULIDs (`int_01J…`, `shp_01J…`). Hierarchical `acme:store:…` ids and slugs are no longer accepted as references.
- References point from child to parent only (`applicationRef`, `interfaceRef`). Applications no longer list their contents, and Data Model documents are gone.
- Every document carries a versioned `$schema` URL (`https://wasms.dev/schemas/0.6/<path>`).
- Every top-level document requires `name` and compact `provenance` (`origin`, `verified`, `confidence`). Schemas check structure only; completeness is reported by the linter's readiness levels.
- `formType` became `protocol`, and `schemas/forms/` became `schemas/protocols/`.
- Export layout: type folders, files named by id, a generated `index.md`. Change history is never exported.

### Behaviour
- Observations gain a `response` block (status, content type, body Shape, signature criteria), `fieldAccess` (field-level authorization), `controlRef`, `contextRefs` and `evidence`. Outputs are named extractions with a `from` location.
- Dispositions add `rate-limited`, `redirected`, `blocked` and `partial`.
- Inputs carry their value source directly: `literal`, `expression`, `computed`, `roleRelative`, `generated`, `fuzz`, `external` or `variable`. Observation `when` was removed.
- One runtime expression grammar (`$steps.login.outputs.token`, `Bearer {$session.accessToken}`); `literal` is never interpolated.
- States gain `establishedBy` (a login Workflow), `session` rules and `authSchemeRef`. Contexts (tenant, MFA, feature flags) are separate labels.
- New objects: AuthScheme (including OAuth 2.0 metadata), Context, Control (WAF, rate limiter, bot defence, with selectors, exemptions, bypasses and observed rate limits).
- Findings have `kind: behavior | vulnerability`, target and evidence references, an external key, a lifecycle status, severity and CWE/OWASP/ASVS classifications.
- Evidence: HAR 1.2 exchanges, redacted at ingest and addressed by sha256.
- Interaction identity is a per-protocol signature; duplicates on one Interface are a lint error.

### Protocols
- New `document` protocol for HTML-serving Interfaces, with a `client` block (framework, CSP, routes, storage, postMessage listeners, DOM sinks, bundles).
- Full GraphQL and SOAP representations; REST gains a `discriminator` for RPC-style endpoints.
- Scanner safety: Target Scope `excludes`, Interaction `safety` and `doNotFuzz`, Workflow `teardown`, parameter insertion hints, external test links.

### Shapes
- Kinds use short names (`"kind": "uuid"`), and a generated dispatcher (`schemas/kinds/shape.json`) validates inline and standalone Shapes in any JSON Schema validator.
- Shapes are inline by default; standalone Shapes are for reused types and data-flow keys.

### Registries and tooling
- Vocabulary registries in `registry/` (semantics, standard flows, finding codes, credential, auth scheme, control and client-trait types, context dimensions, sink types, technologies, encodings, computed functions). Unknown terms are allowed; the linter suggests registered ones.
- New `@wasms/core` package (types, ids, validator, graph index, linter, signatures, expressions, evidence) and `@wasms/cli` (`wasms validate | lint | matrix | index | migrate | new-id | rules`).
- Lint rules have ids (`WASMS-Lnnn`) and are documented in [docs/lint-rules.md](docs/lint-rules.md).
- Examples: the Acme Store SPA, a GraphQL API, a SOAP service and an OAuth authorization-code flow.

## Earlier versions

These entries were reconstructed from the git history in December 2026 and are approximate.

### 0.5.0 (2026-07-29)
- Shape Kinds as separate schemas under `schemas/kinds/`, referenced by URL.
- Encoding registry (`registry/encodings/`).
- Reworked example and docs.

### 0.4.0 (2026-07-27)
- Protocol forms reorganised (`schemas/forms/rest`, `graphql`, `websocket`) under `formType`.

### 0.3.0 (2026-07-21 to 2026-07-27)
- First-class Workflow objects (Arazzo-inspired steps over Interaction ids).
- First-class Role and Principal objects with ownership ([ADR 0001](docs/decisions/0001-workflows-and-roles.md)).
- Graph objects composed by references only; the explorer app and REST transformer.

### 0.2.0 (2026-07-21)
- Initial public schemas: core objects, primitives, REST/GraphQL/WebSocket forms, docs.
