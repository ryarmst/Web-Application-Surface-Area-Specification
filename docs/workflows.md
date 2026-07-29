# Workflows

A **Workflow** is an ordered composition of Interactions (and nested Workflows) that accomplishes something — a business-specific flow or a standard one (authentication, password reset, checkout). Workflows are defined at **Application scope** and are the prescriptive, executable layer built on the observational core: each Step instantiates an observed Interaction into a runnable sequence.

The design is inspired by [Arazzo](https://github.com/OAI/Arazzo-Specification) (the OpenAPI Workflows Specification), with one central substitution: **Steps reference WASMS `interactionRef`s, not OpenAPI operations.**

## Structure

```json
{
  "id": "acme:shop:workflow:login",
  "name": "login",
  "description": "Password login that establishes an authenticated session.",
  "standardFlow": "authentication",
  "inputs": [
    { "name": "username", "shapeRef": "acme:shop:shape:username", "required": true },
    { "name": "password", "shapeRef": "acme:shop:shape:password", "required": true }
  ],
  "producesStates": ["acme:shop:state:authenticated"],
  "outputs": { "token": "$steps.submit.outputs.token" },
  "steps": [ /* Step objects */ ]
}
```

- `standardFlow` — an optional label marking recognizable flows so tooling knows which test cases to apply (token reuse and host-header injection on a `password-reset`, session-fixation on `authentication`, …). There is **no template library**: real implementations vary too widely (consider how many ways a password reset can work). The label is only a category tag; recommended values are listed in the schema, but it is free-form.
- `inputs` — required inputs, referenced by steps as `$inputs.<name>`.
- `producesStates` — the States a successful run establishes. This is what ties Workflows back to the core: an Interaction whose preconditions require `authenticated` is satisfied by **any** Workflow that produces it, decoupling "I must be logged in" from the specific login flow.
- `outputs` — named results, each a runtime expression, usually over step outputs.
- `dependsOn`, `onSuccess`, `onFailure` — optional ordering and default control-flow actions.

## Step

```json
{
  "stepId": "submit",
  "description": "Submit credentials.",
  "interactionRef": "acme:shop:iface:rest-api:login",
  "stateRef": "acme:shop:state:anonymous",
  "bindings": [
    { "target": "username", "from": "$inputs.username" },
    { "target": "password", "from": "$inputs.password" }
  ],
  "successCriteria": [
    { "type": "simple", "condition": "$statusCode == 200" },
    { "context": "$response.body", "condition": "$.token != null", "type": "jsonpath" }
  ],
  "outputs": { "token": "$response.body#/token" },
  "onFailure": [
    { "name": "retry-throttle", "type": "retry", "retryLimit": 2, "retryAfter": 3,
      "criteria": [ { "type": "simple", "condition": "$statusCode == 429" } ] },
    { "name": "stop", "type": "end" }
  ]
}
```

- `interactionRef` **or** `workflowRef` (exactly one) — the target; `workflowRef` nests a sub-workflow.
- `observationRef` — optional. Pins the expected observed variant; the step inherits its `disposition` and outcomes as the success expectation. Omit and use `successCriteria` for a self-described expectation.
- `stateRef` — the State (Role/Principal + request shaping) the step runs as.
- `bindings` — supply values to the target's parameters and `${variables}`. Each binding maps a `target` name to a runtime expression (`from`) or a literal (`value`, which may embed `{$expr}`). This is where an Interaction's `provider: workflow` Variables get resolved.
- `successCriteria` — assertions ([Criterion](#criteria)) that must all hold.
- `onSuccess` / `onFailure` — [control flow](#control-flow).
- `outputs` — values extracted from the response for later steps.

## The variable → binding seam

An Interaction Observation marks a value it cannot fix as a `${name}` Variable with `provider: workflow`. A Workflow Step then **binds** that name to a runtime expression:

```json
{ "target": "orderId", "from": "$steps.create-order.outputs.id" }
```

So `${orderId}` (observational placeholder) becomes `$steps.create-order.outputs.id` (executable value) at the workflow layer. The two brace syntaxes stay distinct: `${name}` is an Observation Variable; `$steps.…` / `{$expr}` is a workflow runtime expression.

## Runtime expressions

Adapted from Arazzo; resolved at execution time. Bare form starts with `$`; embed inside a string with `{$expr}`.

| Expression | Meaning |
| --- | --- |
| `$inputs.<name>` | A workflow input |
| `$steps.<stepId>.outputs.<name>` | A named output of an earlier step |
| `$steps.<stepId>.response.status` | Status of an earlier step's response |
| `$steps.<stepId>.response.body#/ptr` | A value in an earlier response body (JSON Pointer) |
| `$steps.<stepId>.response.headers.<name>` | A response header of an earlier step |
| `$workflows.<workflowId>.outputs.<name>` | Output of a depended-upon workflow |
| `$principal.id` / `$principal.username` / `$principal.roleRefs` / `$principal.credential.secretRef` | The acting identity from the step's State (fields match `principal.json`) |
| `$statusCode`, `$response`, `$request` | The current step's response/request (in criteria) |

## Criteria

A Criterion asserts a condition. `type` is `simple` (operators `==`, `!=`, `<`, `>`, `<=`, `>=`, `&&`, `||`), `regex`, `jsonpath`, or `xpath`. `context` (a runtime expression selecting what to evaluate) is required for `regex`/`jsonpath`/`xpath`. All criteria in a list must hold.

Inside a step's `successCriteria`, the shorthand roots `$statusCode`, `$response`, `$request`, `$url`, and `$method` refer to **that step's own** exchange (equivalent to `$steps.<thisStep>…`). Use the full `$steps.<other>…` form to reference an earlier step.

## Control flow

Branching is defined up front. Each step's `onSuccess` / `onFailure` holds Actions evaluated in order; the first whose `criteria` all hold fires.

- `end` — terminate the workflow (success or failure per the list).
- `goto` — jump to another `stepId` or `workflowRef`.
- `retry` — re-execute (usually the current step) up to `retryLimit`, waiting `retryAfter` seconds.

Defaults: a successful step proceeds to the next; a failed step fails the workflow. Workflow-level `onSuccess`/`onFailure` provide defaults for steps that define none.

## Workflows and Interactions

Workflows and Interactions are **separate but interoperable** schemas. Both can establish States (Interactions via `outcome.producesState`, Workflows via `producesStates`), and a `precondition` may name `priorWorkflows` as well as `priorInteractions`. This gives the "a workflow is one more capability that accomplishes something" feel without collapsing the two shapes into one object.

**Precedence when expressing prerequisites:** prefer required **States** (`preconditions.statesAllOf`) — any Interaction outcome or Workflow that `producesStates` the required State satisfies it, which keeps the requirement decoupled from a specific flow. Use `priorInteractions` / `priorWorkflows` only when a specific prior step matters and no State captures it. Workflow `dependsOn` is for whole-workflow ordering, not per-Interaction gating.

## Relationship to Arazzo

| Arazzo | WASMS |
| --- | --- |
| `operationId` / `operationPath` | `interactionRef` (+ optional `observationRef`) |
| external `sourceDescriptions` | implicit: the Application graph |
| step `parameters` / `requestBody` | step `bindings` |
| `successCriteria`, Criterion types | `successCriteria`, same Criterion types |
| success/failure actions (`end`/`goto`/`retry`) | Actions (same) |
| `$steps` / `$inputs` / `$outputs` expressions | same, plus `$principal` |
| Components + Reusable | Application-level reuse; **no** template library (see `standardFlow`) |
