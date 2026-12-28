# ADR 0027: Engagements hold scope, and review status is removed

- Status: Accepted
- Date: 2026-12-27
- Changes: [ADR 0017](0017-scanner-safety.md) (the meaning of `excludes`) and [ADR 0021](0021-navigation.md) (`reviewStatus`)

## Context

`reviewStatus` on Interactions, Workflows and Shapes mixed two things: progress (`unreviewed`, `in-progress`, `reviewed`) and scope (`out-of-scope`). Testers do not mark every object as they go, so the progress values were rarely true. Observations and provenance already show what was tested and confirmed.

Scope belongs to one test, but a model is reused and developed across many. Scope stored on an Interaction is wrong as soon as the next test starts.

## Decision

- **`reviewStatus` is removed**, with the rule `WASMS-A010`, which suggested setting it. The rule's number is not reused.
- A new top-level type, **Engagement** (`eng_`), holds a test's dates and its `inScope` and `outOfScope` rules ([Engagements](../engagements.md)). Nothing in the rest of the model refers to it.
- Rules select by Target Scope, Interface, Interaction, `group` or URL pattern, because GraphQL and SOAP Interactions share one URL. `outOfScope` wins, and no `inScope` rules means everything.
- Scope is **worked out, never stored** on the Interactions.
- A Target Scope's **`excludes`** means "dangerous to request in any test", not "outside the engagement".

## Consequences

- Coverage can be measured against one Engagement: pairs it leaves out do not count as untested.
- Without an Engagement chosen, everything counts, so small models need nothing new.
- The name "Target Scope" now suggests more than the type means. Renaming it is left for a later version.
- 0.6.0 is unreleased, so there is no migration: delete `reviewStatus` from models written against an earlier draft.
