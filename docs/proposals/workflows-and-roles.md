# Proposal: Workflows and a first-class Role/Principal model

Status: **accepted — implemented in 0.3.0**. This document is retained only for design rationale. The **normative** specifications are [roles-and-principals.md](../roles-and-principals.md) and [workflows.md](../workflows.md); prefer those for anything concrete (this page intentionally omits schema sketches so it cannot be copied as current).

WASMS 0.5 later replaced the older data typing model with Shapes. That change does not alter the workflow and authorization decisions described here.

## Decisions as implemented

- **Roles are flat** — no inheritance hierarchy (applications vary too much for a modeled `admin ⊇ customer` to be reliable).
- **Principal is the concrete user object** — `username`, `credential` (prefer `secretRef`, inline `value` permitted), and `owns` (Entity instances, for IDOR) are first-class. States reference Roles via `roleRefs` and an optional `principalRef`.
- **No Workflow Template library** — implementations vary too widely (consider the many shapes of a password reset). A free-form `standardFlow` label on Workflow marks recognizable flows for test targeting instead.
- **Branching is defined up front** — step `onSuccess`/`onFailure` Actions (`end`/`goto`/`retry`) and all four Criterion types shipped in the first cut.
- **Workflows and Interactions stay separate but interoperable** — both establish States (`producesStates` / `outcome.producesState`); preconditions accept `priorWorkflows`.

## Why Arazzo, and what we took

[Arazzo](https://github.com/OAI/Arazzo-Specification) (the OpenAPI Workflows Specification) is the closest prior art. It is prescriptive and sits over OpenAPI operations; WASMS is observational and sits over its own Interaction graph. The step/criterion/expression machinery transfers cleanly; the OpenAPI coupling does not.

| Arazzo construct | WASMS equivalent |
| --- | --- |
| Arazzo Document (root) | The Application (workflows are Application members) |
| `sourceDescriptions` (external OpenAPI/Arazzo) | implicit: the Application graph itself |
| Step `operationId` / `operationPath` | Step `interactionRef` (+ optional `observationRef`) — the core substitution |
| Step `workflowId` | Step `workflowRef` (nested workflows) |
| Step `parameters` / `requestBody` | Step `bindings` (resolve parameters and `${variables}`) |
| `successCriteria`, Criterion (`simple`/`regex`/`jsonpath`/`xpath`) | same |
| Success/Failure Actions (`end`/`goto`/`retry`) | same |
| Runtime expressions (`$steps`, `$inputs`, …) | same, plus a `$principal` root |
| Components + Reusable | Application-level reuse; **no template library** (a `standardFlow` label instead) |

## Why this fit the existing model

The 0.2.0 core was already shaped for workflows, so this was composition rather than a bolt-on:

- `preconditions.priorInteractions` + `producesState` were the hand-drawn version of a workflow.
- The `Variable` `provider: workflow` was added precisely as the placeholder a step binding fills from a prior step's output.
- `disposition` + Outcomes give steps their success semantics with no new vocabulary.
- States are what workflows **produce** (authentication → `authenticated`) and what later Interactions **require**, which decouples "I must be logged in" from the specific flow that logs in.

## Roles/Principals rationale

Authorization is common enough to deserve first-class objects. Roles are the **rows** of the authorization matrix (State `roleRefs` × Interaction → `disposition`). Principals give the matrix concrete identities and give IDOR its two-actor structure: two Principals of the same Role, one owning a resource (`owns`) and one not, plus a `role-relative` Variable with `ownership: "other"`, reveal whether ownership is enforced. Credentials are referenced (`secretRef`) rather than embedded, keeping secrets out of the graph.
