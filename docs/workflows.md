# Workflows

A Workflow is an ordered sequence of steps over Interactions (or other Workflows) that accomplishes something: signing in, placing an order, resetting a password. Workflows are how sessions are created ([state.md](state.md#sessions)) and how multi-step behaviour is replayed. The design follows [Arazzo](https://spec.openapis.org/arazzo/latest.html), with steps that reference WASMS Interactions instead of OpenAPI operations.

## Structure

The Acme Store login Workflow:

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
      "successCriteria": [{ "condition": "$statusCode == 200" }],
      "outputs": { "accessToken": "$response.body#/accessToken" }
    }
  ],
  "outputs": { "accessToken": "$steps.login.outputs.accessToken" },
  "producesStates": ["st_01M8QEDC0C000000000000000C", "st_01M8QEDC0D000000000000000D", "st_01M8QEDC0E000000000000000E"],
  "provenance": { "origin": "manual", "verified": true, "confidence": 1 }
}
```

| Property | Meaning |
| --- | --- |
| `standardFlow` | A recognisable flow type from `registry/standard-flows.json` (`authentication`, `password-reset`, `oauth2-authorization-code`, `checkout`…), so tools know which tests apply. A category label, not a template. |
| `inputs` | Named inputs, read by steps as `$inputs.<name>`. |
| `steps` | The sequence. |
| `teardown` | Steps that always run after the main sequence, to clean up what it created. |
| `outputs` | Named results, each an expression, usually over step outputs. |
| `producesStates` | States a successful run establishes. |
| `dependsOn` | Workflows that must run first; their outputs are `$workflows.<id>.outputs.<name>`. |
| `onSuccess`, `onFailure` | Default actions for steps that define none. |
| `externalTests`, `group`, `reviewStatus`, `tags` | Links and navigation. |

## Steps

| Property | Meaning |
| --- | --- |
| `stepId` | Unique within the Workflow, including teardown (`WASMS-L012`). |
| `interactionRef` or `workflowRef` | Exactly one: the Interaction to send, or a nested Workflow. |
| `observationRef` | The Observation this step expects to reproduce. It must belong to `interactionRef` (`WASMS-L015`). Its outputs become the step's outputs, and its inputs supply values the bindings do not. |
| `stateRef` | The State the step runs as. |
| `contextRefs` | Contexts that hold during the step. |
| `bindings` | Values for the target's parameters and inputs: `{target, literal | expression | computed}`. `target` is a parameter name, Variable name, Workflow input name or body path. |
| `successCriteria` | Criteria that must all hold. |
| `onSuccess`, `onFailure` | Control flow. |
| `outputs` | Extra named values, as expressions over the step's own exchange. |

`$steps.<stepId>.outputs.<name>` must name an earlier step and one of its outputs: either a key of its `outputs` or an output of its Observation (`WASMS-L016`). The OAuth example relies on the second form: its `login` step names the Observation that extracts `code` from the `Location` header, and the next step binds `$steps.login.outputs.code`.

## Criteria

A Criterion is a condition used in `successCriteria`, action `criteria`, response signatures, Control block signatures and session rules:

| `type` | `condition` | `context` |
| --- | --- | --- |
| `simple` (default) | An expression compared with `==`, `!=`, `<`, `>`, `<=`, `>=`, combined with `&&` and `||`: `$statusCode == 401` | not used |
| `regex` | A regular expression | required: what to match, e.g. `$response.body` |
| `jsonpath` | A JSONPath condition: `$.errors[0].extensions.code == 'FORBIDDEN'` | required |
| `xpath` | An XPath expression | required |

Inside a step, `$statusCode`, `$response`, `$request`, `$url` and `$method` refer to that step's own exchange.

## Control flow

`onSuccess` and `onFailure` hold actions, evaluated in order; the first whose `criteria` all hold fires.

| `type` | Effect |
| --- | --- |
| `end` | Stop the Workflow. |
| `goto` | Jump to a `stepId` or a `workflowRef` (exactly one). |
| `retry` | Run the step again up to `retryLimit` times, waiting `retryAfter` seconds. |

Without actions, a successful step continues to the next step, and a failed step fails the Workflow.

## Workflows and preconditions

An Interaction that needs a signed-in user should say so with `preconditions.statesAnyOf` or `statesAllOf`. Any Workflow that lists the State in `producesStates` (or any Interaction outcome with `producesState`) satisfies it, so the requirement does not depend on one particular login flow. Use `priorInteractions` or `priorWorkflows` only when a specific earlier step matters.
