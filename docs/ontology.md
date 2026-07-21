# Ontology

This document defines the WASMS object model for version 0.1.0.

## Application

Top-level graph root.

Contains or references:

- Target Scopes (named reachable origins)
- Interfaces
- Data Model
- Value Sets (shared enums / allow-lists)
- Technologies
- Application-level shared States
- Roles and Principals
- Workflows
- Findings

Schema: `schemas/core/application.json`

## Target Scope

A **Target Scope** is a named, concrete origin where the Application is reachable (production-api, staging-api, …). Target Scopes are defined at Application scope and referenced by Interfaces. There is no separate Environment object — a Target Scope *is* the reachability context.

- `urlRegex` (required) — strict match for in-scope URLs; include path constraints here (the scope filter)
- `baseUrl` — authoritative origin used to construct concrete requests
- `hostname`, `ipAddress`, `port`, `scheme` (`http`/`https`), `tls`, `protocol` (`HTTP/1.1`, `HTTP/2`, …)

Schema: `target-scope.json`

## Interface

A distinct application surface with:

- a **Form** (grammar of the interface)
- exactly one **`targetScopeRef`** (scope) — the same surface at another origin is a separate Interface
- available **States** (anonymous, authenticated-user, …)
- **Interactions**
- optional Interface-level technologies and findings

REST and GraphQL are separate Interfaces. Equivalent capabilities get separate Interactions on each Interface.

Schema: `schemas/core/interface.json`

## Form

Form = protocol grammar (routing, input locations, message structure). Forms are reusable and extensible.

Shipped in 0.1:

- **REST Form** — full enough for mapping
- **WebSocket Form** — stub (HTTP upgrade remains the web entry)
- **GraphQL Form** — stub
- **Custom** — soap / aura / rpc / custom placeholder

The Form does not own individual operations. Interactions own representations.

Schemas under `schemas/forms/`

## Interaction

Observable capability on one Interface.

Owns:

- `representation` — Form-specific executable shape
- `preconditions` — required States and/or prior Interactions
- `observations` — Input/State → Output/Outcome sets with a disposition
- optional findings

### REST representation

```json
{
  "formType": "rest",
  "method": "POST",
  "path": "/orders/{orderId}",
  "parameters": [
    {
      "name": "orderId",
      "in": "path",
      "required": true,
      "data": {
        "fieldRef": "acme:shop:data:Order.id",
        "role": "identifier"
      }
    }
  ]
}
```

Path `{tokens}` must match `in=path` parameter names. Bind parameters to Data Model fields so URL data participates in data-flow tracing.

Schema: `schemas/core/interaction.json`

## Observation, Input, Output, Outcome

**Observation** — one observed variant of an Interaction: a `stateRef` + inputs and the resulting outputs/outcomes, plus:

- `disposition` — request-level result: `allowed` | `denied` | `not-found` | `invalid` | `error` | `other`. This is the authorization/QA-matrix axis.
- `variables` — named runtime placeholders (see [Variable](#variable)) referenced from Input `value`s via `${name}`.
- `examples` — references (`ref` + optional `medium`) to concrete captured exchanges in an external evidence store built later.
- `provenance` — optional when/how the observation was recorded.
- `when` — input-shaped discriminator between siblings under the same State.

An Observation must carry at least one of `inputs`, `outputs`, `outcomes`, or `disposition`.

**Input** — accepted/observed input; prefer `parameter` name + `data` binding over hardcoded values. An Input's `value` may be a literal or a string containing `${name}` placeholders that reference the Observation's Variables. `constraints` describe the value space (dataType, valueSetRef, pattern).

**Output** — returned data; bind to Data Model fields when possible.

## Variable

A **Variable** is a named runtime placeholder declared on an Observation and referenced from Input `value`s via the `${name}` token. It lets you document and construct a request without pinning a fixed value.

- `provider` — how the value is resolved at run time: `fuzz` (an injection point exercised with many payloads), `workflow` (supplied by a prior step, resolved by a Workflow Step binding), `role-relative` (a value defined relative to the acting Principal, e.g. another user's id for IDOR testing), `generated` (fresh per run), `external` (tester/config supplied).
- `ownership` — for `role-relative` variables: `self` | `other` | `any`, resolved against `Principal.owns` (the IDOR axis).
- Optional `dataType`, `valueSetRef`, `pattern`, `fieldRef` (data-flow binding), and `example`.

Two brace syntaxes coexist and mean different things: `{name}` in a REST `path` is a structural **path-parameter slot**; `${name}` in a `value` is a **runtime variable** substituted at execution time. See [Forms](forms.md#variables-and-placeholders).

Schema: `variable.json`

**Outcome** — effect:

- `create` | `read` | `update` | `delete` | `search`
- `side-effect` | `authenticate` | `deauthenticate` | `authorize` | `state-change` | `other`

Outcomes may set `entityRef` / `fieldRefs` and `producesState` / `clearsState`.

Outputs describe representation data; Outcomes describe effects; disposition describes whether the attempt was permitted. All can appear on the same Observation.

## State and Precondition

**States** are declared on (or referenced by) the Interface, and may be shared at Application scope. A State is a self-contained set of conditions — `roleRefs` / optional `principalRef` plus request-shaping headers/cookies — with no inheritance or merge. See [state.md](state.md).

**Preconditions** on an Interaction express:

- `statesAnyOf` / `statesAllOf`
- `priorInteractions` (interactionRef + description, optional `producesState`)
- `priorWorkflows` (workflowRef + description, optional `producesState`)
- free-form `otherRequirements`

## Role and Principal

**Role** — a flat authorization role (`customer`, `admin`, …); no inheritance hierarchy. The rows of the authorization matrix.

**Principal** — a concrete acting identity (test user, service account): `username`, `roleRefs`, `credential` (prefer `secretRef` over inline secrets), and `owns` (Entity instances it owns, for IDOR). States reference Roles via `roleRefs` and an optional concrete `principalRef`.

See [roles-and-principals.md](roles-and-principals.md). Schemas: `role.json`, `principal.json`.

## Workflow

**Workflow** — an Application-level, ordered composition of Interactions (and nested Workflows) that accomplishes a business-specific or standard flow. The prescriptive/executable layer over the observational core.

- `steps` — each targets an `interactionRef` (or `workflowRef`), runs as a `stateRef`, resolves parameters/`${variables}` via `bindings` to runtime expressions, asserts `successCriteria`, extracts `outputs`, and branches via `onSuccess`/`onFailure` Actions (`end`/`goto`/`retry`).
- `producesStates` — States a successful run establishes; satisfies Interaction preconditions requiring them.
- `standardFlow` — optional category label (e.g. `authentication`, `password-reset`) for test targeting; no template library.
- `inputs` / `outputs` — referenced by runtime expressions `$inputs.<name>` / `$steps.<id>.outputs.<name>`.

See [workflows.md](workflows.md). Schemas: `workflow.json`, `workflow-step.json`, `criterion.json`, `action.json`.

## Data Model, Entity, Field, Value Set

The Data Model holds conceptual business entities, not transport DTOs.

- **Entity** — User, Order, Payment, …
- **Field** — typed properties; may reference a Value Set; may be `sensitive` or `identifier`
- **Value Set** — application-level allow-list referenced by fields and parameters
- **Data Binding** — `fieldRef` / `entityRef` + `role` (`read`, `write`, `read-write`, `identifier`, `filter`)

## Finding

Behavioral observation, not a classic pentest finding write-up.

Required: `name`, `state`, `description`, `status`, `provenance`. Optional `code` carries a stable taxonomy identifier (from a shared vocabulary, once one exists) so findings aggregate across documents where free-text `name`/`state` would not.

Example: CORS on an Interface with `state: reflects-origin-with-credentials`.

Statuses: `observed` | `confirmed` | `refuted` | `unknown` | `outdated`

## Technology

Shared library object (`library:technology:…`) with optional vendor/version. Applications and Interfaces reference Technologies by id. The library content itself is out of scope for 0.1; only the schema is defined.
