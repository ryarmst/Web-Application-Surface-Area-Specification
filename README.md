# Web Application Surface Mapping Specification (WASMS)

WASMS is a descriptive specification for mapping the surface area of web applications and services. It is a set of related JSON Schema documents, documentation, and (later) tooling.

Testers record what they observe: interfaces, interactions, inputs, outcomes, the states they occur in, and behavioral findings. The model is intentionally not a prescriptive API contract (unlike OpenAPI).

## Status

Version **0.2.0** — schemas and documentation only. No application models or CLI yet. 0.2.0 replaced the inherited scoped-context/Context model with self-contained **State** objects, made Interfaces single-Environment, and added observation `disposition`, `examples`, and `provenance`.

## Repository layout

```
schemas/
  meta/           # identifiers, references, provenance, shared object base
  primitives/     # URL, hostname, HTTP method, MIME type, etc.
  core/           # Application, Interface, Interaction, Data Model, Finding, ...
  forms/          # Form grammars (REST, WebSocket stub, GraphQL stub)
docs/             # human documentation
examples/         # reserved for future sample application graphs
TODO.md           # planned work
```

## Core ideas

- **Descriptive, not prescriptive** — record observations and conclusions, not expected contracts.
- **Composable objects** — small objects linked by stable identifiers in a multi-file graph.
- **Behavior vs representation** — an Interaction is what happens; a Form describes how it appears on the wire.
- **State, not inheritance** — ambient conditions (principal/role, applied headers) are self-contained State objects referenced explicitly; no cascade or merge.
- **Executable detail** — Interaction representations (REST method/path/params) plus Target `baseUrl` and State headers are detailed enough to construct real invocations.
- **Data flow** — Inputs/Outputs/parameters bind to an Application Data Model for cross-interaction tracing.
- **Authorization matrix** — each Observation records the State it ran in and a `disposition` (allowed/denied/…), so access-control coverage falls out of the graph.

## Quick ontology

| Object | Role |
| --- | --- |
| Application | Graph root: environments, interfaces, data model, shared states, technologies |
| Environment | Named reachability context with one or more Target Scopes |
| Target Scope | URL regex (scope) + baseUrl (execution), host, port, scheme, TLS, HTTP protocol |
| Interface | A Form-scoped surface bound to one Environment, with its available States and Interactions |
| State | Principal/role + request-shaping headers/cookies; self-contained, referenced not inherited |
| Form | Protocol grammar (REST, GraphQL, WebSocket, …) |
| Interaction | Observable capability + wire representation + Observations |
| Observation | Specific Input/State → Output/Outcome set with a disposition |
| Data Model | Business entities and fields (not transport payloads) |
| Finding | Behavioral observation (e.g. CORS state) with provenance |
| Technology | Shared library object referenced by apps/interfaces |

See [docs/overview.md](docs/overview.md) and [docs/ontology.md](docs/ontology.md).

## Identifiers

Human-readable, colon-separated:

```
org:app
org:app:iface:interface
org:app:iface:interface:interaction
org:app:state:name
org:app:data:Entity.field
library:technology:nginx
```

See [docs/identifiers.md](docs/identifiers.md).

## JSON Schema

All schemas use **JSON Schema draft 2020-12**. Validate documents against the schema for that object kind (for example `schemas/core/application.json`).

## Relationship to other specs

- **OpenAPI** — not compatible by design. WASMS may reuse useful ideas (parameter `in`, path templates) but remains observational and Form-agnostic.
- **Arazzo** — workflows are out of scope for 0.1. Preconditions and Interaction identifiers are shaped so sequenced workflows can be added later without redesigning the core.
