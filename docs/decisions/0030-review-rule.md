# ADR 0030: Which language-model writes wait for review

- Status: Accepted (rule accepted 2026-12-22 with the M6 plan, built in phase L2)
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

- **A fact** is a document or an Observation inside one, as in ADR 0026. Adding an Observation to a verified Interaction changes no verified fact, so it is applied. This is how a model records something that contradicts a verified fact.
- **Verified** is the fact's own flag, or the one it inherits. Writing out inherited provenance without changing it is not a change.
- **A person wrote it** when its provenance has origin `manual`, or when a changeset with source `explorer` or `manual` changed it. The changeset that created the application does not count, because copying a model into a store is not writing it.
- **An `llm` write may not record a new fact with origin `manual`.**
- `wasms mcp --review all` holds every write. `--read-only` removes the tool.

## Consequences

- An agent can build and correct its own model without a person. A person sees only changes to what was already established.
- Mixed changesets are refused, not split by the store, because the parts can depend on each other and only the caller knows whether they do.
- Anything a person edits in the explorer needs review from then on, even if the edit was small.
- A verified fact that is changed and accepted becomes unverified, and has to be verified again. Observations that inherited the flag keep it.
- The rule covers `llm` writes only. Importers and scans are held only when asked (`--pending`).
