# ADR 0008: Interaction identity

- Status: Accepted
- Date: 2026-12-17
- Review findings: F4, R11 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

Importers must decide whether two requests are the same Interaction. 0.5 had no rule, so the same endpoint could be modelled twice.

## Decision

Each protocol defines a canonical **signature**:

- REST: method + path template (parameter names erased) + request content type normalised to lowercase `type/subtype`, omitted for bodyless requests, plus an optional **`discriminator`** (`{in, nameOrPath, value}`) for RPC-over-HTTP endpoints.
- GraphQL: path + operation type + operation name, or the document hash when unnamed.
- SOAP: path + SOAPAction + `{namespace}operation`.
- document: method + path + navigation kind (+ discriminator, added 2026-12-29 for forms that send `_method`).
- WebSocket: path + direction + message name (+ discriminator).
- A custom protocol (`x-`): the members that `representation.signature` names, or the whole representation (added 2027-01-01, [ADR 0032](0032-protocol-registry.md)).

The parts of each are listed in `registry/protocols.json` since ADR 0032.

Two Interactions on one Interface with the same signature are an error (`WASMS-L005`). Path-template inference rules (numeric, UUID, ULID, hex, email and token segments, named from the preceding segment) are part of the spec.

## Consequences

- `interactionSignature` and `inferPathTemplate` in `@wasms/core` implement this; importers cluster traffic with them.
