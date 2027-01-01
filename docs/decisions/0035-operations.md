# ADR 0035: An Interaction says what it does

- Status: Accepted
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

**Importers do not guess it.** They already derive `safety` from the method, which is a guardrail and errs on the careful side. An action guessed from a method would be read as a fact.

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
