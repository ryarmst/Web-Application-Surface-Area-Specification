# Ontology

This page lists the WASMS 0.6 object types. Each top-level document has an `id` with a type prefix, a `$schema` URL, a `name`, and `provenance` ([identifiers.md](identifiers.md)). Every type except Application and Interaction points to its Application with `applicationRef`.

| Type | Prefix | Schema | Parent reference |
| --- | --- | --- | --- |
| Application | `app_` | `core/application.json` | none (root) |
| Target Scope | `tgt_` | `core/target-scope.json` | `applicationRef` |
| Interface | `ifc_` | `core/interface.json` | `applicationRef`, `targetScopeRef` |
| Interaction | `int_` | `core/interaction.json` | `interfaceRef` |
| Observation | `obs_` | `core/observation.json` | nested in its Interaction |
| Shape | `shp_` | `core/shape.json` | `applicationRef` |
| Entity | `ent_` | `core/entity.json` | `applicationRef` |
| State | `st_` | `core/state.json` | `applicationRef` |
| Context | `ctx_` | `core/context.json` | `applicationRef` |
| Role | `rol_` | `core/role.json` | `applicationRef` |
| Principal | `prn_` | `core/principal.json` | `applicationRef` |
| Auth Scheme | `auth_` | `core/auth-scheme.json` | `applicationRef` |
| Workflow | `wf_` | `workflows/workflow.json` | `applicationRef` |
| Control | `ctl_` | `core/control.json` | `applicationRef` |
| Finding | `fnd_` | `core/finding.json` | `applicationRef` |

## Surface

An **Application** is the system under test. It holds a name, description and the technologies observed (`technologies`, names from `registry/technologies.json`). A graph contains exactly one.

A **Target Scope** is a reachable origin. `urlRegex` decides what is in scope, `excludes` lists URL patterns that must not be touched, and `baseUrl` is used to build requests.

An **Interface** is one surface on one Target Scope with one `protocol` (`rest`, `graphql`, `soap`, `websocket`, `document`, or an `x-` extension). It may name the Auth Schemes it accepts, the States that should appear in its authorization matrix (`applicableStateRefs`), and default response signatures per disposition. A `document` Interface (an HTML-serving site) also has a `client` block. See [protocols.md](protocols.md).

An **Interaction** is one capability of an Interface, described by a protocol-specific `representation` (for REST: method, path template, parameters). It carries a `safety` level, `doNotFuzz`, preconditions, navigation fields (`group`, `reviewStatus`, `tags`), links to external tests, and its Observations.

An **Observation** records one way the Interaction behaved: the State it ran as, the inputs and where their values came from, the response and its signature, named outputs, outcomes, field-level access, a disposition and evidence. See [observations.md](observations.md).

## Data

A **Shape** describes a value: its Kind (`string`, `uuid`, `json-object`…), encodings, meaning (`semantic`) and whether observed values may be stored (`tracking`). Shapes are inline by default; standalone Shape documents are for reused types and data-flow keys. See [shapes.md](shapes.md).

An **Entity** is a business object (User, Order) whose fields point to Shapes. See [data-model.md](data-model.md).

## Actors

A **Role** is an authorization label. A **Principal** is a test identity with Roles, a credential handle, and the Entity instances it owns. See [roles-and-principals.md](roles-and-principals.md).

A **State** is an actor: an optional Principal and Roles, the Workflow that establishes its session, session rules, and the request inputs every request in this State carries. A **Context** is an orthogonal condition (tenant, MFA, feature flag) recorded as a label. See [state.md](state.md).

An **Auth Scheme** describes how the application authenticates: its type, where session values travel, the login Workflow and OAuth 2.0 metadata. See [auth-schemes.md](auth-schemes.md).

## Behaviour over time

A **Workflow** is an ordered set of steps over Interactions, with bindings, success criteria, control flow and teardown. Login Workflows establish States. See [workflows.md](workflows.md).

## Defences and results

A **Control** is middleware that changes responses: a WAF, rate limiter, bot defence or gateway. It attaches to Interactions by selector. See [controls.md](controls.md).

A **Finding** records either a behaviour (`kind: behavior`, such as "other customers' orders return 404") or a vulnerability (`kind: vulnerability`, with severity and classifications). See [findings.md](findings.md).

**Evidence** is a stored HTTP exchange (a HAR entry) addressed by its sha256 hash. It is not a graph document; documents refer to it by hash. See [evidence.md](evidence.md).
