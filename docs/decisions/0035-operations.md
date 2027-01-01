# ADR 0035: An Interaction says what it does

- Status: Accepted. Amended 2027-01-01: importers write an operation where the model says enough.
- Date: 2027-01-01
- Builds on: [ADR 0016](0016-protocols.md) (protocols), [ADR 0017](0017-scanner-safety.md) (safety), [ADR 0014](0014-vocabularies.md) (vocabularies)

## Context

A general test case selects its targets by meaning: "every Interaction that reads one object by id", "every Interaction that deletes". A model could say what a value means (`semantic`, `entityRef` on a parameter). It could not say what an Interaction does. The action existed only as the `effect` of an outcome inside an Observation, so an Interaction without Observations had none, and one with several Observations could have several.

Tools guessed from the method. That fails for RPC-style endpoints (`POST /api?action=getUser`), for GraphQL and SOAP, and for a `POST` that searches.

## Decision

**An Interaction can carry an `operation`:**

```json
"operation": { "action": "read", "entityRef": "ent_…", "scope": "instance" }
```

- `action` (required) is a value of the same list as `Outcome.effect`: `create`, `read`, `update`, `delete`, `search`, `side-effect`, `authenticate`, `deauthenticate`, `authorize`, `state-change`, `other`. The list is now `schemas/primitives/effect.json`, and both places refer to it.
- `entityRef` names the Entity it acts on.
- `scope` is `instance` (one object, which a parameter identifies) or `collection` (the set: a list, a search, a create).

**It is the modeller's statement of purpose.** The outcomes of Observations stay the evidence of what happened. The two can differ, and the difference is worth seeing: a "read" that an Observation shows to update something.

**Lint.** `WASMS-L110` (mapped) reports an action that contradicts `safety` in an obvious way: `read` or `search` with `destructive`, and `create`, `update`, `delete`, `state-change` or `side-effect` with `safe`. `WASMS-L210` (scan-ready) reports an Interaction whose allowed Observations have outcomes, none of which is the stated action.

**Importers do not guess it from the method.** They already derive `safety` from the method, which is a guardrail and errs on the careful side. An action guessed from a method would be read as a fact. The [amendment](#amendment-2027-01-01-importers-write-an-operation-where-the-model-says-enough) says where they write one.

## Consequences

- A test case can select by `operation.action`, `operation.scope` and `operation.entityRef`, together with the `semantic` and `entityRef` of parameters.
- `operation` and `safety` overlap but answer different questions: what it does, and how careful a tool must be. Neither is derived from the other.
- `operationPhrase` in `@wasms/core` gives the text "read Order (instance)", and `wasms mcp` shows it in the line of an Interaction.
- The name `operationOf` in `@wasms/core` is older and means the short label (method and path). It keeps its meaning.
- One Interaction has one operation. An endpoint that does several things by a parameter is several Interactions with a `discriminator`.
- The `effect` list is closed. ADR 0037 records why.

## Alternatives considered

- **Derive it from outcomes.** It needs Observations, and is then evidence, not intention.
- **A free-text verb.** Tests could not select on it.
- **A registry of actions with `x-` names.** `Outcome.effect` is a closed enum in 0.6, and two lists for one idea would drift. `other` covers what the list lacks.
- **Tags.** `tags` are for people. A tag has no Entity and no scope.

## Amendment (2027-01-01): importers write an operation where the model says enough

The decision kept importers from guessing an action from a method. A method is weak evidence. A method together with the shape of the path and an Entity that somebody gave to a path parameter is strong: `GET /orders/{orderId}`, where `orderId` names an Order, reads one Order.

**The HAR, Burp and OpenAPI importers write `operation` for a `rest` Interaction in these cases only:**

| Request | Operation |
| --- | --- |
| `GET` on a path that ends in a path parameter with an `entityRef` | `read`, `instance`, that Entity |
| `PUT` or `PATCH` on such a path | `update`, `instance` |
| `DELETE` on such a path | `delete`, `instance` |
| `GET` on the path that such a path continues, on the same Interface | `read`, `collection` |
| `POST` on that path | `create`, `collection` |

- **A list is `read`, not `search`.** `search` means that criteria choose the objects. A method and a path do not show that.
- **Nothing else is written.** Not for other methods, for a path that goes on after the parameter, for a collection whose instance paths name two Entities, for an Interaction with a `discriminator`, for an outbound one, or for the other protocols.
- **An operation that is there is never replaced.** A person who corrects one keeps the correction. An Interaction that a person verified or accepted gets none, like every other change an import could make to it.
- **It has no provenance of its own.** The Interaction's provenance covers it, as it covers `safety`. The report of the import names the Interactions it set.

The importers give no parameter an `entityRef`, so the first import of a capture writes no operation. The rule takes effect when a person or another tool has said which Entity a parameter names. `inferOperation` in `@wasms/import` is the rule as code.

Not done: operations for GraphQL, SOAP and WebSocket, for sign-in and sign-out requests that the importer recognises, and from the outcomes of Observations.
