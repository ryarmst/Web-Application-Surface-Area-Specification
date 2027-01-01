# ADR 0030: Which language-model writes wait for review

- Status: Accepted (rule accepted 2026-12-22 with the M6 plan, built in phase L2). Amended 2026-12-31: the request of established Observations, and changes a person accepted. Amended by [ADR 0031](0031-mapping-decisions.md): facts a person marked accepted. Amended by [ADR 0034](0034-intended-access.md#amendment-2027-01-01-a-rule-can-have-provenance-of-its-own): rules of intended access with provenance of their own.
- Date: 2026-12-29
- Builds on: [ADR 0026](0026-offline-verification-and-write-rules.md) (provenance write rules)

## Context

`wasms mcp` lets a language model change a model (`propose_changes`). Queuing every such write would stop an agent from building a model: a pending changeset is not in the current state, so the agent would not see its own work. Applying every write would let a model that is wrong, or misled by text in a captured response, replace what a person established.

ADR 0026 already stops an `llm` write from leaving anything it changes verified. It does not stop one from replacing a verified fact with an unverified one.

## Decision

The store applies the review rule to every changeset with source `llm`, whichever program writes it.

| The changeset | Result |
| --- | --- |
| Adds facts, or changes or deletes only unverified facts that no person wrote | Applied |
| Changes or deletes only facts that are verified or that a person wrote | Held: it becomes a pending changeset |
| Mixes the two | Refused, with both lists, unless the caller asks for all of it to wait |

- **A fact** is a document or an Observation inside one, as in ADR 0026. Anything else with an id, such as a link to an external test, is part of the fact that holds it. Adding an Observation to a verified Interaction changes no verified fact, so it is applied. This is how a model records something that contradicts a verified fact.
- **A rule of `intendedAccess`** can have provenance of its own ([ADR 0034](0034-intended-access.md#amendment-2027-01-01-a-rule-can-have-provenance-of-its-own)). It has no id and stays part of its Interaction. Changing or removing one that is verified, or that a person wrote (origin `manual`) or accepted, holds the Interaction, even when the Interaction itself is a model's. A model cannot write a rule as verified, as a person's or as accepted.
- **The request of an Interaction** (its `representation`, `protocol` and `interfaceRef`) is what its Observations are results of. Changing it is held when one of them is verified or a person's, even if the Interaction itself is not: a verified result of `GET` says nothing about `DELETE`.
- **Verified** is the fact's own flag, or the one it inherits. Writing out inherited provenance without changing it is not a change.
- **A person wrote it** when its provenance has origin `manual`, when a changeset with source `explorer` or `manual` changed it, when a person accepted a model's change to it that had to wait, when a person undid a change to it (in the explorer or with `wasms store revert`), or when its `provenance.review` is `accepted`. The changeset that created the application does not count, because copying a model into a store is not writing it.
- **An `llm` write may not record a new fact with origin `manual`.**
- **Reverts and evidence purges** cannot wait in the queue, so one that a model makes is refused when it changes a fact that needs review.
- `wasms mcp --review all` holds every write. `--read-only` removes the tool.

## Consequences

- An agent can build and correct its own model without a person. A person sees only changes to what was already established.
- Mixed changesets are refused, not split by the store, because the parts can depend on each other and only the caller knows whether they do.
- Anything a person edits in the explorer needs review from then on, even if the edit was small.
- A verified fact that is changed and accepted becomes unverified, and has to be verified again. Until then it counts as a person's, so the next change to it waits too. Observations that inherited the flag keep it.
- While a change waits, the document can go on changing, for example when the model adds an Observation. Accepting keeps both changes when they are to different facts, and reports a conflict when they are to the same one. Each mapping decision kept on a document counts as a fact of its own here.
- The rule covers `llm` writes only. Importers and scans are held only when asked (`--pending`).
