# Proposal: Workflows and a first-class Role/Principal model

Status: **accepted — implemented in 0.3.0**. This document is retained for design rationale; the normative docs are [roles-and-principals.md](../roles-and-principals.md) and [workflows.md](../workflows.md).

Decisions applied, differing from the original draft below:

- **Roles are flat** — no `inherits` hierarchy (apps vary too much).
- **Principal is the user object** — `username`, `credential`, and `owns` (ownership for IDOR) are first-class.
- **No Workflow Template library** — implementations vary too widely; a free-form `standardFlow` label on Workflow marks recognizable flows for test targeting instead.
- **Branching is defined up front** — `onSuccess`/`onFailure` Actions (`end`/`goto`/`retry`) and full Criterion types ship in the first cut, not a later phase.
- **Secrets may be referenced or stored** — `credential.secretRef` is preferred, inline `value` permitted; a secure-storage mechanism may follow.

The remainder is the original proposal.

---


## Goals

1. Define **Workflows** at the Application level: ordered compositions of Interactions (and sub-workflows) that accomplish something — business-specific flows and standard flows (authentication, password reset, registration, token refresh, …).
2. Make Workflows **executable by later tooling**: a workflow plus the graph should be enough to drive a real sequence of requests, resolving values produced by earlier steps.
3. Promote **roles/users** from free-strings to well-defined objects so the authorization matrix, IDOR testing, and workflow credentials all rest on the same foundation.
4. Take structural inspiration from **Arazzo** while staying true to WASMS's observational core.

## What we take from Arazzo (and what we don't)

Arazzo (OpenAPI Workflows Specification 1.0.1) is the closest prior art. It is prescriptive and sits over OpenAPI operations; WASMS is observational and sits over its own Interaction graph. The step/criterion/expression machinery maps over cleanly; the OpenAPI-coupling does not.

| Arazzo construct | WASMS equivalent | Notes |
| --- | --- | --- |
| Arazzo Document (root) | The **Application** is already the root | `workflows` / `workflowRefs` become Application members |
| `info` | Application `metadata` | no new object |
| `sourceDescriptions` (external OpenAPI/Arazzo) | implicit: the Application graph itself | steps reference in-graph Interaction ids; cross-application sources deferred |
| Workflow `workflowId` | Workflow `id` | WASMS identifier |
| Workflow `inputs` (JSON Schema) | Workflow `inputs` (typed params, bound to Data Model / Value Sets) | |
| Workflow `dependsOn` | Workflow `dependsOn` (workflowRefs) **and/or** State preconditions | prefer decoupling via "requires State X" over hard workflow ordering |
| Workflow `outputs` | Workflow `outputs` (runtime expressions) + `producesStates` | |
| Workflow `parameters` | Workflow-level shared step bindings | |
| Step `operationId` / `operationPath` | Step `interactionRef` (+ optional `observationRef`) | **the core substitution**: steps target Interactions, not OpenAPI ops |
| Step `workflowId` | Step `workflowRef` | nested workflows |
| Step `parameters` / `requestBody` | Step `bindings` (parameter/variable → runtime expression) | resolves an Interaction's `${...}` variables, especially `provider: workflow` |
| Step `successCriteria` | Step `successCriteria` (Criterion[]) + expected `disposition` | |
| Step `onSuccess` / `onFailure` | Step `onSuccess` / `onFailure` actions (`end` / `goto` / `retry`) | phase C |
| Step `outputs` | Step `outputs` (name → runtime expression over the response) | |
| Criterion (`simple`/`regex`/`jsonpath`/`xpath`) | Criterion (adopt as-is) | |
| Success/Failure Action | Action (adopt, simplified) | |
| Components + Reusable | Application-level reusables **+ a Workflow Template library** | templates are a WASMS addition (see below) |
| Runtime expressions (`$steps`, `$inputs`, …) | WASMS runtime expressions (adapted; adds `$principal`) | |

**We deliberately keep the observational core intact.** Interactions and Observations still describe *what was seen*. A Workflow is the *prescriptive/executable* layer built on top: it declares a plan ("log in, then create an order, then …") whose steps instantiate observed Interactions. This is the one place WASMS is intentionally prescriptive, and that is fine — it is what makes automation possible.

## The seam that already exists

We are not bolting workflows on: 0.2.0 was shaped for them.

- **`preconditions.priorInteractions` + `producesState`** already sketch "do X before Y, which establishes state Z." Workflows formalize this.
- **`Variable` with `provider: workflow`** was added precisely as the placeholder a workflow step fills from a prior step's output. A workflow step's `bindings` resolve exactly these.
- **`disposition` + Outcomes** give steps their success semantics without inventing new vocabulary.
- **States** are what workflows *produce* (authentication → `authenticated` state) and what later Interactions *require*.

## Part 1 — Roles and Principals (do this first)

Roles are currently a `string[]` on State. Promote them so the authorization matrix has well-defined rows and workflows have real credentials.

### Role (new, Application-level)

```json
{
  "id": "acme:shop:role:admin",
  "name": "admin",
  "description": "Back-office administrator.",
  "inherits": ["acme:shop:role:customer"],
  "entitlements": ["manage-orders", "manage-users"]
}
```

- `inherits` — role hierarchy (admin ⊇ customer); tooling expands transitively for matrix coverage.
- The authorization matrix becomes **Role × Interaction → disposition**, derived from Observations whose State resolves to that Role.

### Principal (new, Application-level) — a concrete test identity

```json
{
  "id": "acme:shop:principal:customer-a",
  "name": "customer-a",
  "description": "Primary customer test account.",
  "roleRef": "acme:shop:role:customer",
  "credentialRef": "secret:acme/shop/customer-a",
  "notes": "Owns order O-1001 used for IDOR baselines."
}
```

- `credentialRef` is an **opaque handle** into an external secret store. **No literal secrets ever live in a WASMS document.**
- Principals give IDOR testing its two-actor structure: `customer-a` (owner) vs `customer-b` (other), same Role. A `role-relative` Variable resolves to "an entity owned by a principal other than the acting one."

### State changes

- `State.roles: string[]` → `State.roleRefs: identifier[]` (references to Role objects).
- Add optional `State.principalRef` for a concrete acting identity (used by workflow auth and IDOR). Abstract role-only States omit it.
- A State remains "the condition a request runs under"; it now names *who* precisely (role, optionally principal) while still optionally carrying request headers/cookies.

This is a breaking change to State and is the reason to sequence it before workflows.

## Part 2 — Workflow object model

### Workflow (new, Application-level)

```json
{
  "id": "acme:shop:workflow:password-reset",
  "name": "password-reset",
  "description": "Anonymous user resets a forgotten password via emailed token.",
  "implementsTemplate": "library:workflow-template:password-reset",
  "inputs": [
    { "name": "email", "dataType": "email", "fieldRef": "acme:shop:data:User.email", "required": true }
  ],
  "dependsOn": [],
  "steps": [ /* Step objects, in order */ ],
  "outputs": { "resetAt": "$steps.confirm.outputs.timestamp" },
  "producesStates": [],
  "onFailure": [ { "name": "abort", "type": "end" } ]
}
```

### Step (new)

```json
{
  "stepId": "request-token",
  "description": "Request a reset token for the given email.",
  "interactionRef": "acme:shop:iface:rest-api:request-password-reset",
  "observationRef": "acme:shop:iface:rest-api:request-password-reset:obs:default",
  "stateRef": "acme:shop:state:anonymous",
  "bindings": [
    { "target": "email", "from": "$inputs.email" }
  ],
  "successCriteria": [
    { "type": "simple", "condition": "$statusCode == 202" }
  ],
  "outputs": {},
  "onFailure": [ { "name": "retry-once", "type": "retry", "retryLimit": 1, "retryAfter": 2 } ]
}
```

- `interactionRef` (or `workflowRef` for a nested workflow) — the target.
- `observationRef` (optional) — pins the expected observed variant, inheriting its `disposition` and outcomes as the success expectation. If omitted, the step declares its own `successCriteria`.
- `stateRef` — the State/principal the step runs as (which Role, which credentials).
- `bindings` — map each of the Interaction's parameters / `${variables}` (especially `provider: workflow` ones) to a runtime expression or literal.
- `outputs` — name values extracted from the response for later steps.

### Criterion (adopt from Arazzo)

```json
{ "context": "$response.body", "condition": "$.token != null", "type": "jsonpath" }
```

`type`: `simple` | `regex` | `jsonpath` | `xpath`. `simple` supports `==`, `!=`, `<`, `>`, `<=`, `>=`, `&&`, `||` over expressions and literals. `context` required for `regex`/`jsonpath`/`xpath`.

### Action (adopt, simplified)

- Success action `type`: `end` | `goto` (`stepId` or `workflowRef`).
- Failure action `type`: `end` | `goto` | `retry` (`retryLimit`, `retryAfter`).
- Optional `criteria` gating when the action fires.

## Part 3 — Runtime expressions

Adapted from Arazzo; adds a WASMS `$principal` root. Used in step `bindings.from`, `outputs`, criteria, and workflow `outputs`.

| Expression | Meaning |
| --- | --- |
| `$inputs.<name>` | A workflow input |
| `$steps.<stepId>.outputs.<name>` | A named output of an earlier step |
| `$steps.<stepId>.response.status` | Response status of an earlier step |
| `$steps.<stepId>.response.body#/json/pointer` | A value in an earlier step's response body |
| `$steps.<stepId>.response.headers.<name>` | A response header of an earlier step |
| `$workflows.<workflowId>.outputs.<name>` | Output of a depended-upon workflow |
| `$principal.id` / `$principal.role` / `$principal.credentialRef` | The acting identity (from the step's State) |

String embedding uses Arazzo's `{$expr}` form, e.g. `"Bearer {$steps.login.outputs.token}"`.

### Two syntaxes, kept distinct

- `${name}` — an **Observation Variable** placeholder (observational layer; name only). Unchanged.
- `$steps.…` / `{$…}` — a **workflow runtime expression** (execution layer), only inside Workflow objects.

A workflow step *resolves* an Interaction's `${name}` variable by binding that name to a runtime expression: `{ "target": "victimUserId", "from": "$steps.list-others.outputs.someUserId" }`. This is the concrete realization of `provider: workflow`. (Open decision D1: whether to instead unify both under `${…}`.)

## Part 4 — Standard workflow templates

Many flows are standard. A **Workflow Template** is a shared-library object (like Technology) describing an abstract flow: its expected inputs, outputs, produced States, and role of each step — without app-specific ids.

```
library:workflow-template:authentication
library:workflow-template:password-reset
library:workflow-template:registration
library:workflow-template:logout
library:workflow-template:token-refresh
library:workflow-template:mfa-challenge
```

A concrete Workflow sets `implementsTemplate: "library:workflow-template:password-reset"`. Tooling can then:

- recognize "this app's auth flow" generically across applications,
- check template conformance (does the app's reset flow have the expected steps/outputs?),
- drive standard security tests (token reuse, host-header injection on reset links, rate-limiting) against any app that implements the template.

Template *definitions* are out of scope for the first cut (schema only, like Technology in 0.1); the `implementsTemplate` hook and the identifier convention go in with Workflows.

## Part 5 — Workflows as composite capabilities

Per the framing "a workflow is one more Interaction that accomplishes something," Workflows are **interoperable** with Interactions without being merged:

- Both Interactions and Workflows may declare `producesStates`.
- `preconditions.priorInteractions` generalizes to `priorSteps` that accept an `interactionRef` **or** `workflowRef`.
- An Interaction requiring `statesAllOf: [authenticated]` can be satisfied by *any* workflow that produces `authenticated` — decoupling "I need to be logged in" from "here is the specific login flow."

Keeping them as separate schemas (different shapes: steps vs representation) while sharing the State-production contract gives the composite feel without overloading one object.

## Proposed phasing

- **Phase A — Roles/Principals.** Role + Principal objects; `State.roleRefs` (+ `principalRef`); redefine the auth matrix over Roles. Small, unblocks everything else. Breaking change to State.
- **Phase B — Workflow core.** Workflow + Step + Criterion + runtime expressions; workflow inputs/outputs; `producesStates`; linear execution; `retry`/`end` only. Enough to drive real sequences.
- **Phase C — Control flow.** `goto` branching, `dependsOn`, nested `workflowRef` steps, full Criterion types.
- **Phase D — Templates.** `implementsTemplate` + template identifier convention; seed library definitions.
- **Phase E — Tooling (separate project).** Expression resolver + executor; auth-matrix generator; template-conformance checker.

## Open decisions (recommendations in bold)

- **D1 — Expression syntax.** Adopt Arazzo's `$steps…` / `{$expr}` verbatim (familiarity, reusable mental model) and keep `${name}` strictly for Observation Variables? **Recommend yes** — two clearly-scoped syntaxes, each matching its origin.
- **D2 — Data flow of record.** Explicit step-output expressions as the source of truth, with Data Model `fieldRef` as an analytical overlay? **Recommend yes** — expressions are unambiguous and executable; field joins stay for tracing/analysis.
- **D3 — Principals now or later.** Introduce Principal (with opaque `credentialRef`) in Phase A, or stay roles-only and treat credentials as external executor config? **Recommend introduce now** — auth workflows and IDOR both need a concrete two-actor identity, and an opaque handle keeps secrets out of the spec.
- **D4 — Step target granularity.** Reference an Interaction only, or Interaction + optional `observationRef`? **Recommend optional `observationRef`** — pins expected disposition/outcome and reuses observed detail; falls back to explicit `successCriteria`.
- **D5 — Control-flow scope for v1.** Linear + `retry`/`end` in Phase B, defer `goto`/branching to Phase C? **Recommend yes** — most standard flows are linear; branching adds executor complexity best deferred.
- **D6 — Workflow ↔ Interaction.** Separate schemas sharing the `producesStates` contract, vs unifying into one "capability" object? **Recommend separate + interoperable.**
- **D7 — Secrets.** Confirm the spec stores only credential *references*, never literals. **Recommend hard rule.**
