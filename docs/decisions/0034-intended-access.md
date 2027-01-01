# ADR 0034: Intended access is part of the model

- Status: Accepted. Amended 2027-01-01: a rule can have provenance of its own.
- Date: 2027-01-01
- Builds on: [ADR 0001](0001-workflows-and-roles.md) (Roles), [ADR 0007](0007-responses-and-dispositions.md) (dispositions), [ADR 0018](0018-findings.md) (Findings)

## Context

An Observation records what a State got: its `disposition`. Nothing in the model recorded what a Role should get. An authorization flaw is a difference between the two, so it could not be computed from a model. The analysis rules guessed from names (`WASMS-A005`) and from Role sets (`WASMS-A003`), and each testing tool kept the judgement elsewhere: in a test plan, in code, or in a person's head.

`Role.entitlements` is a list of free strings. It documents, and no tool can evaluate it against an Interaction.

## Decision

**An Interaction can state who should be able to use it.** `intendedAccess` is a list of rules:

```json
"intendedAccess": [
  { "who": { "roleRef": "rol_…" }, "access": "allowed", "objects": "own", "basis": "stated", "note": "The API documentation says a customer reads their own orders." },
  { "who": { "roleRef": "rol_…" }, "access": "allowed" },
  { "who": { "anyone": true }, "access": "denied" }
]
```

- `who` has exactly one member: `roleRef`, `anyone: true` (every State, signed in or not) or `authenticated: true` (every State that is signed in).
- `access` is `allowed` or `denied`.
- `objects` is `own` or `any` (default `any`). It has meaning for an allowed rule on an Interaction that addresses one Entity instance: `own` means instances the acting Principal owns.
- `basis` is `stated` (the owner of the application or its documentation says so) or `assumed` (the modeller concluded it; the default).
- `note` is free text, for example the source of a stated rule.

**A State that no rule covers has no stated intention.** An empty or absent list claims nothing.

**How the rules decide for a State.**

1. Rules that name one of the State's Roles decide first. If one of them is `allowed`, the State is allowed: Roles add up.
2. Without such a rule, an `authenticated` rule decides for a State that is signed in.
3. Without that, an `anyone` rule decides.

A State is anonymous when it has neither a Principal nor Roles. Only `anyone` rules apply to it. When several allowed rules decide, `objects` is `own` only if all of them say `own`.

**Analysis compares intention with observation.**

- `WASMS-A017` (high): an `allowed` Observation of a State that is intended to be denied. Also an `allowed` Observation on another Principal's object where the intention is `objects: "own"`. Whose object it is comes from the Observation's inputs: a `roleRelative` input with ownership `other`, or a literal that `Principal.owns` gives to another Principal for the Entity of the parameter.
- `WASMS-A018` (low): a `denied` Observation of a State that is intended to be allowed, when the State has no allowed Observation on the Interaction.

**Lint.** A `roleRef` that does not resolve is `WASMS-L002`, as for every reference. `WASMS-L109` (mapped) reports two rules with the same `who` that disagree.

**`wasms matrix` marks a cell with `!`** when its Observations contradict the intention.

## Consequences

- An authorization flaw can be computed from a model alone, and each result says whether the intention was stated or assumed.
- A tool that plans authorization tests can read which States should be refused, and no longer needs a judgement of its own.
- `Role.entitlements` stays as documentation. Nothing reads it.
- A rule had no provenance of its own at first. `basis` and `note` say where it comes from, and the Interaction's provenance covered the rest. The [amendment](#amendment-2027-01-01-a-rule-can-have-provenance-of-its-own) adds it.
- Contexts are not part of a rule. An intention that depends on a tenant or a feature flag cannot be stated yet.
- `WASMS-A003`, `WASMS-A004` and `WASMS-A005` stay. They work without `intendedAccess`, and a model with rules gets both kinds of result.

## Alternatives considered

- **Rules on the Role** ("a Customer may read orders"). One place for each Role, but each rule would need a selector for Interactions, and the reader of an Interaction could not see who may use it.
- **A separate policy document.** Models that have no rules would stay smaller, but a third place beside Interactions and Findings would have to be kept in step with both.
- **Structured `entitlements`.** It would change what an existing member means.
- **An expected disposition on each cell of the matrix**, per State. States are test sessions; the intention is about Roles. A new test account would need new rules.
- **Deny by default for unlisted Roles.** A model with one rule would then report every other access as a flaw. "Not stated" is the safer reading, and `{ "who": { "anyone": true }, "access": "denied" }` says deny by default in one line.

## Amendment (2027-01-01): a rule can have provenance of its own

An Interaction's rules often come from another source than the Interaction. An importer records the Interaction from traffic, a person adds one rule from the API documentation, and a language model proposes two more. With one provenance for all of them, a rule that a model guessed looked like the work of whoever wrote the Interaction, and a reviewer could not tell which rules still need a look.

**A rule can carry `provenance`,** the same object that documents and Observations carry (`schemas/meta/provenance.json`):

```json
{ "who": { "anyone": true }, "access": "denied", "provenance": { "origin": "inferred", "verified": false, "confidence": 0.5, "source": "llm" } }
```

- It is optional. Without it, the Interaction's provenance covers the rule, as before.
- `basis` and `provenance` answer different questions. `basis` says what the rule rests on: the owner's statement, or the modeller's conclusion. `provenance` says who recorded it and whether a person has verified it.
- It changes nothing about how the rules decide. `intendedAccess` and `accessMismatches` do not read it.
- A rule has no id, so it stays part of its Interaction and is no fact of its own in the store ([ADR 0030](0030-review-rule.md)).

**The rules for provenance apply to it.**

- `WASMS-L103` reports a rule with origin `inferred` that is not verified, as for a document. `WASMS-L206` does not apply: a rule is a statement and has no evidence.
- A write with source `llm` may not record a rule as verified, as a person's (origin `manual`), as corroborated or as accepted. A scan may not create a verified rule. The store refuses such a write.
- A language model's change to, or removal of, a rule that is verified or that a person wrote or accepted waits for review. The Interaction is what waits, because the rule is part of it. Adding a rule beside it does not wait.
- `propose_changes` of `wasms mcp` gives a rule that it adds to an existing Interaction the provenance `inferred`, unverified, source `llm`, unless the rule names one. A rule created together with its Interaction needs none: the Interaction's is the model's.

**Consequences.** Existing models are unchanged. The explorer shows a rule's provenance under the rule. A rule that a person adds there, or whose meaning they change (who, access, objects or basis), gets origin `manual`, so that it stays a person's rule in a folder that is imported into another store without its history. A changed note leaves the provenance alone. Anything else about it is edited as JSON. A review status on a rule (`provenance.review`) is stored and not acted on, except that a model cannot set `accepted` or `rework`.

**Alternative considered:** rules as facts of their own in the store, each held or applied by itself. A rule would need an id, and the review queue, history and merging work by id. The Interaction as the unit that waits is coarser and needs none of that.
