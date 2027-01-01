# ADR 0031: Mapping decisions and review status

- Status: Accepted (2026-12-31, with the [L3 design](../../notes/l3-design.md))
- Date: 2026-12-31
- Builds on: [ADR 0026](0026-offline-verification-and-write-rules.md) (verification), [ADR 0030](0030-review-rule.md) (review rule)

## Context

Code can read what a captured request says. What it means, such as whether `/b/dune` holds a value or whether `200` with an error is a refusal, is a judgement by a person or a language model. A check can show that a judgement is wrong, but never that it is right. So judgements must be applied the same way to every exchange, survive the next capture, and be visible to a person.

## Decision

**A language model decides, and code applies.** `map_traffic` takes small decisions. Code writes each into the model, reads every stored exchange again, moves the Observations that are now read otherwise, and runs the mapping checks. Applying a decision twice changes nothing.

**Decisions live in the model.** Where it has a place for one, it goes there. The rest go under the extension `x-wasms-import`, which importers read, so `wasms import` maps the next capture the same way:

| Decision | Stored in |
| --- | --- |
| `session` | The Auth Scheme's `sessionIdentifiers`, and `sessionHashes` in the State's extension |
| `disposition` | The Interface's `defaultSignatures`, or `results` in the Interaction's extension |
| `operation`, `template`, `skip`, `no-fit` | `operations`, `templates`, `skip` and `noFit` in the Target Scope's extension, with paths below its base URL |

Each decision in a list is a fact of its own when a waiting change is merged with a later one. Two changes to the same decision conflict.

**Skipped requests stay visible.** Every `skip` has a reason, and check results list the skips first. Requests with `no-fit` stay unresolved, so a mapping with one does not pass.

**A model's choice of evidence verifies nothing.** An Observation whose exchanges were linked only by `llm` writes is not verified by them. An exchange that an import, a scan or a person links later does verify it.

**Nor does an import that follows a model's word.** An import links an exchange to the Observation that its State and its result lead to. The link verifies nothing when only a model said which these are:

| Only a model said | How |
| --- | --- |
| who sent the requests | `state` in `ingest_capture` |
| whose session it is | a `session` decision, unless the recording names the State |
| what the answer means | a `disposition` decision |

Once a person accepts the State, the Interaction or the Interface that holds the decision, or it is verified, the link counts. For `state` in `ingest_capture`, a person, a scan or an import that does not depend on a model has to link an exchange. What such an import shows about the operation itself still counts. `wasms verify` reads all this from the store's history.

**Review status is separate from `verified`.** `verified` says that evidence matched. The optional `provenance.review` says whether a person looked:

| `state` | Set by | Meaning |
| --- | --- | --- |
| (absent) | | Nobody has reviewed it |
| `question` | Anyone | The `note` asks a person something |
| `rework` | A person | The `note` says what to change |
| `accepted` | A person | Correct as it is |

- An accepted fact counts as the person's, so a model's change to it waits.
- When an import, a scan or a model changes what an accepted fact says, the status is cleared. A model's change to a fact also clears `rework`. Linking other evidence clears neither.
- Accepting an Interaction covers its Observations that have no provenance of their own. One that changes gets its own, without the acceptance, and the Interaction stays accepted.
- Nothing waits for a review. Unreviewed facts are used like any other.

**An exchange can name its State.** The optional `state` of an Exchange is the name that a recording gave it. It is outside the hash, so the same request keeps its identity. The store keeps it per application, not in the shared evidence file.

**`ingest_capture` reads one folder.** It exists only when `wasms mcp` is started with `--captures <folder>`. It takes a file name, never a path, and does not follow links. It may create an application, and writes as `import`, because only code reads the file.

## Consequences

- A rebuild never removes a parameter or an Observation because its exchange was purged. It removes only what a decision leaves without requests and an importer made. An Observation with purged evidence goes when a `skip` or `no-fit` covers its whole Interaction, and stays when it covers only some paths of it.
- Evidence that a person pinned stays linked when a decision moves, splits or merges Observations.
- A decision can change facts that a person wrote. It then waits as a whole, and the other decisions in the call are applied.
- A `results` entry applies to one Interaction. An Interface has room for one signature per disposition, so a second one has to go on Interactions.
- A folder has no history, so `wasms verify` on a folder cannot tell who linked an exchange, and does not apply that rule.
