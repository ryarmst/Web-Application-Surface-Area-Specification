# Workflows

A **Workflow** is an ordered, executable sequence of steps over Interactions (or nested Workflows)—such as signing in, placing an order, resetting a password, or completing an OAuth 2.0 authorization-code flow.

Workflows serve two roles in WASMS:
1. **Establishing sessions:** States reference a login Workflow in `establishedBy` so tools can obtain fresh tokens/cookies at run time.
2. **Replaying multi-step business flows:** Steps pass extracted outputs forward, verify `successCriteria`, handle retries/branching, and clean up created data in `teardown`.

The design is adapted from [Arazzo](https://spec.openapis.org/arazzo/latest.html) (the OpenAPI Workflows Specification), substituting WASMS `interactionRef`s for OpenAPI operations.

---

## Example: A Login Workflow

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/workflows/workflow.json",
  "id": "wf_01M8QEDC110000000000000011",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Log in",
  "standardFlow": "authentication",
  "inputs": [
    { "name": "username", "required": true, "shapeRef": "shp_01M8QEDC0J000000000000000J" },
    { "name": "password", "required": true, "shapeRef": "shp_01M8QEDC0K000000000000000K" }
  ],
  "steps": [
    {
      "stepId": "login",
      "interactionRef": "int_01M8QEDC0S000000000000000S",
      "observationRef": "obs_01M8QEDC150000000000000015",
      "bindings": [
        { "target": "username", "expression": "$inputs.username" },
        { "target": "password", "expression": "$inputs.password" }
      ],
      "successCriteria": [
        { "condition": "$statusCode == 200" }
      ],
      "outputs": {
        "accessToken": "$response.body#/accessToken"
      }
    }
  ],
  "outputs": {
    "accessToken": "$steps.login.outputs.accessToken"
  },
  "producesStates": [
    "st_01M8QEDC0C000000000000000C",
    "st_01M8QEDC0D000000000000000D",
    "st_01M8QEDC0E000000000000000E"
  ],
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1
  }
}
```

## Workflow Properties

| Property | Purpose |
| --- | --- |
| `standardFlow` | Optional category tag from [`registry/standard-flows.json`](../registry/standard-flows.json) (`authentication`, `password-reset`, `oauth2-authorization-code`, `checkout`, …) so scanners know which flow-specific test checks apply. |
| `inputs` | Named inputs passed into the Workflow, read by steps as `$inputs.<name>`. |
| `steps` | Ordered list of steps to execute. |
| `teardown` | Cleanup steps that always run after `steps` finish (for example, deleting a test order). |
| `outputs` | Named results exported by the Workflow (usually from `$steps.<stepId>.outputs.<name>`). Become `$session.<name>` when used in `State.establishedBy`. |
| `producesStates` | States established by a successful run. |
| `dependsOn` | Prerequisite Workflows whose outputs are available as `$workflows.<workflowId>.outputs.<name>`. |
| `onSuccess`, `onFailure` | Default control-flow actions for steps that don't define their own. |
| `externalTests`, `group`, `tags` | External test links and human navigation fields. |

---

## Steps

| Property | Purpose |
| --- | --- |
| `stepId` | Unique identifier across both `steps` and `teardown` (`WASMS-L012`). |
| `interactionRef`, `workflowRef` or `computed` | *(Exactly one)* The Interaction to call, a nested sub-Workflow, or a value to compute ([below](#computation-steps)). |
| `observationRef` | Optional Observation belonging to `interactionRef` (`WASMS-L015`). Supplies default inputs, expected disposition/signature, and named outputs. |
| `stateRef`, `contextRefs` | Actor State and Context labels active for this step. |
| `bindings` | Maps a `target` (parameter name, Variable name, Workflow input name, or body path) to one of `literal`, `expression`, or `computed`. |
| `successCriteria` | List of Criteria (below) that must **all** hold for the step to succeed. |
| `outputs` | Extra named values extracted from this step's exchange. |
| `onSuccess`, `onFailure` | Step-level branching or retry actions. |

When a later step references `$steps.<stepId>.outputs.<name>`, `<name>` must come from either that step's own `outputs` or its `observationRef`'s `outputs` (`WASMS-L016`).

### Computation Steps

A step with `computed` sends nothing. It calls one [computed function](expressions.md#computed-values-computed) and gives the result as its only output, `value`:

```json
{
  "stepId": "nextOrderId",
  "computed": {
    "fn": "add",
    "args": { "value": { "expression": "$steps.create.outputs.orderId" } }
  }
}
```

Later steps read `$steps.nextOrderId.outputs.value`, any number of times, including as the argument of another computation. Each run of the step computes it once, so a random value stays the same for every step that reads it.

- The step **succeeds** when the function gives a value. It **fails** when an argument is unresolved, the function reports an error, or it finds nothing.
- `onSuccess` and `onFailure` work as for any step, so a branch can depend on the result: `$steps.nextOrderId.outputs.value == 1002`.
- There is no exchange and no State. Arguments and Criteria read only `$inputs`, `$steps`, `$workflows` and `$secrets` (`WASMS-L020`), and the other step properties except `description` do not apply.
- To compute over the finished request, such as an HMAC of `$request.body`, use `computed` in the `bindings` of the step that sends it.

---

## Criteria (Used Across WASMS)

A **Criterion** is a reusable assertion shared by Workflow `successCriteria`, Action `criteria`, Observation `response.signature`, Control `blockSignature`, State `session` rules and Auth Scheme session checks. All Criteria in a list must match.

| `type` | Example |
| --- | --- |
| `simple` *(default)* | `{ "condition": "$statusCode == 401" }` |
| `regex` | `{ "context": "$response.body", "condition": "not_found", "type": "regex" }` |
| `jsonpath` | `{ "context": "$response.body", "condition": "$.errors[0].extensions.code == 'FORBIDDEN'", "type": "jsonpath" }` |
| `xpath` | `{ "context": "$response.body", "condition": "//*[local-name()='faultcode'] = 'soap:Client'", "type": "xpath" }` |

Inside a step's own criteria, `$statusCode`, `$response`, `$request`, `$url`, and `$method` refer to that step's exchange. The grammar of each type, comparison rules and the portable regex subset are in [Criteria](criteria.md).

---

## Control Flow (`onSuccess` / `onFailure`)

Actions are evaluated in order; the first action whose `criteria` all hold (or that has no `criteria`) fires:

| `type` | What it does |
| --- | --- |
| `end` | Terminates the Workflow (success or failure according to the list). |
| `goto` | Jumps to a `stepId` in this Workflow or to another `workflowRef` (exactly one). |
| `retry` | Re-runs the step up to `retryLimit` times, waiting `retryAfter` seconds between attempts. |

If no actions are declared, or none of them fires, a successful step moves to the next step and a failed step ends the Workflow in failure.

---

## Expressing Prerequisites Cleanly

Prefer requiring **States** (`preconditions.statesAnyOf` / `statesAllOf`) over naming a specific login flow. Any Workflow with that State in `producesStates` (or any Interaction outcome with `producesState`) satisfies the precondition, keeping endpoints decoupled from how authentication happens. Use `priorInteractions` or `priorWorkflows` only when a specific prior step is strictly required.

---

**Next:** [Controls](controls.md) — recording WAFs, rate limiters, and bot defences.
