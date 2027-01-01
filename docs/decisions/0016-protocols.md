# ADR 0016: Protocols

- Status: Accepted. Amended by [ADR 0032](0032-protocol-registry.md): the protocols are entries of `registry/protocols.json`.
- Date: 2026-12-17
- Review findings: F11, F12 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

0.5 was REST-shaped: `Input.location` assumed HTTP parameters, and browser behaviour had no place.

## Decision

- `formType` becomes **`protocol`**, with the protocol-specific part in **`representation`** (`schemas/protocols/`). Protocols: `rest`, `graphql`, `soap`, `websocket`, `document`, and `x-` extensions.
- GraphQL and SOAP have full representations (operation, variables/parameters, persisted queries, SOAP version and style).
- A **`document`** protocol models HTML-serving Interfaces: navigations, redirects, form posts and callbacks. Its Interface carries a **`client`** block: framework, CSP, routes, storage keys, postMessage listeners, DOM sinks, bundles and the API Interfaces it calls. A full client object model is deferred.
- Examples for GraphQL, SOAP and an OAuth flow keep the core honest.

## Consequences

- `WASMS-L004` reports an Interaction whose protocol differs from its Interface's.
