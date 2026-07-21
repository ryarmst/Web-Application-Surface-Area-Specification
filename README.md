# Web Application Surface Mapping Specification (WASMS)

WASMS is a descriptive specification for mapping the surface area of web applications and services. It is a set of related JSON Schema documents, documentation, and (later) tooling.

Testers record what they observe: interfaces, interactions, inputs, outcomes, the states they occur in, and behavioral findings. The model is intentionally not a prescriptive API contract (unlike OpenAPI).

## Status

Version **0.3.0** — schemas and documentation only. No application models or CLI yet. 0.3.0 added first-class **Role** and **Principal** objects (with ownership for IDOR), an executable **Workflow** layer (Arazzo-inspired: steps over Interaction ids, runtime expressions, criteria, and branching), and moved States to `roleRefs` / `principalRef`. 0.2.0 had replaced the inherited scoped-context model with self-contained **State** objects, collapsed Environment into a directly-referenced **Target Scope**, and added Variable placeholders and observation `disposition` / `examples` / `provenance`.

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
- **Authorization matrix** — each Observation records the State it ran in and a `disposition` (allowed/denied/…), so access-control coverage falls out of the graph. Roles are the matrix rows; Principals add concrete identities and ownership for IDOR.
- **Executable workflows** — multi-step flows compose Interactions with runtime expressions, criteria, and branching (Arazzo-inspired), ready to drive automation.

## Quick ontology

| Object | Role |
| --- | --- |
| Application | Graph root: target scopes, interfaces, data model, states, roles, principals, workflows, technologies |
| Target Scope | Named reachable origin: URL regex (scope) + baseUrl (execution), host, port, scheme, TLS, HTTP protocol |
| Interface | A Form-scoped surface bound to one Target Scope, with its available States and Interactions |
| State | Role/principal + request-shaping headers/cookies; self-contained, referenced not inherited |
| Role | Flat authorization role; rows of the authorization matrix |
| Principal | Concrete test identity: username, roles, credentials, owned entities (IDOR) |
| Form | Protocol grammar (REST, GraphQL, WebSocket, …) |
| Interaction | Observable capability + wire representation + Observations |
| Observation | Specific Input/State → Output/Outcome set with a disposition |
| Variable | Named `${…}` runtime placeholder on an Observation (fuzzing, IDOR/role-relative, workflow-supplied) |
| Workflow | Application-level executable multi-step flow over Interactions (Arazzo-inspired) |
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
org:app:role:name
org:app:principal:name
org:app:workflow:name
org:app:data:Entity.field
library:technology:nginx
```

See [docs/identifiers.md](docs/identifiers.md).

## JSON Schema

All schemas use **JSON Schema draft 2020-12**. Validate documents against the schema for that object kind (for example `schemas/core/application.json`).

## Relationship to other specs

- **OpenAPI** — not compatible by design. WASMS may reuse useful ideas (parameter `in`, path templates) but remains observational and Form-agnostic.
- **Arazzo** — the direct inspiration for the Workflow layer (added in 0.3.0). WASMS Steps target `interactionRef`s instead of OpenAPI operations, and add a `$principal` expression root; see [docs/workflows.md](docs/workflows.md).
