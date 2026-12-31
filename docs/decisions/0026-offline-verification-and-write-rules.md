# ADR 0026: Offline verification and provenance write rules

- Status: Accepted (M5 phase S5). Amended the same day: an Observation is not verified by the exchanges it was recorded from. Amended 2026-12-31: sources that a language model names do not corroborate, nor do sources from before it changed the fact. Amended by [ADR 0031](0031-mapping-decisions.md): exchanges that only a language model linked do not verify.
- Date: 2026-12-20
- Builds on: [ADR 0011](0011-provenance-and-verification.md) (provenance and verification), [ADR 0019](0019-testing-boundary.md) (testing boundary)

## Context

ADR 0011 says a fact becomes verified when its evidence is replayed and matches its response signature, or when an independent source corroborates it, and that language-model inferences never verify themselves. ADR 0019 keeps request execution outside WASMS, so WASMS cannot replay anything. The store (M5) records the source of every write (`manual`, `explorer`, `cli`, `import`, `scan`, `llm`), which makes the "never verify themselves" rule enforceable.

## Decision

**Verification is offline.** `wasms verify` (`verifyGraph` in `@wasms/core`) marks facts verified from what is already recorded:

- **Evidence:** an Observation whose linked exchanges all pass is verified. An exchange passes when the Observation's response signature matches it. Without a signature, the Interface's default signature for the Observation's disposition decides; without that, the status and content type the Observation records. Nothing WASMS-A001 reports may contradict it: the Interface's signature for another disposition, or an Auth Scheme's unauthenticated signature. An Observation whose provenance it inherits gets its own: the origin, source and confidence it inherited, `verified: true`, and the exchanges it was checked against.
- **Not by the exchanges it came from:** an Observation with origin `observed` was recorded from its exchanges. The HAR and Burp importers read its status and propose its signature from them, and group exchanges by the same disposition test, so they pass by construction. Its exchanges are still checked for contradictions, and `wasms verify` reports it as recorded from its own exchanges. A scan's replay, a second source (`corroboratedBy`) or a person verifies it.
- **Nor by exchanges that a language model chose:** when only `llm` writes linked an Observation's exchanges, they do not verify it, whatever its origin ([ADR 0031](0031-mapping-decisions.md)). One that an import, a scan or a person links later does.
- **Corroboration:** a fact recorded by two independent sources is verified. A fact's sources are its provenance's `source` and the new `provenance.corroboratedBy` list. For an Interaction, they also include its Observations that carry their own `observed` or `manual` provenance. Two sources are independent when both are named, they differ, and they are not both inferences.
- **Sources a language model names:** a model can write any `source`, so what it recorded counts as its own inference, whatever it names.
- **Facts a language model changes:** the sources that recorded a fact before a model changed what it says do not vouch for the model's version. Sources recorded later do, and undoing the change makes the earlier ones count again. Descriptions, tags, groups and an Interaction's name say nothing about the application, so changing those does not matter. The OpenAPI importer lists itself once, so importing the same specification again does not renew its record.
- Both are read from the store's history. A folder has none, so there `wasms verify` takes the sources as written.
- Verification never marks a fact unverified. Contradictions are reported, as WASMS-A001 reports them.
- Live replay stays with the orchestrator and http-engine, which write their results back as `scan` changesets.

**`provenance.corroboratedBy`** (optional) lists other sources that recorded the same fact: origin, source, and optionally sourceRef and evidence. The OpenAPI importer adds itself to the Interactions, Auth Schemes and Shapes it matches. A scan write-back can add itself the same way.

**Write rules**, enforced by the store on every document a changeset writes (`checkWriteRules`):

| Source | May mark a fact verified |
| --- | --- |
| `manual`, `explorer` | Yes: a person decides. |
| `cli` | Yes: a person runs the command. `wasms verify` writes as `cli`. |
| `import` | Yes, as the file records it. A folder import (`wasms store import`) carries a model as authored, verified flags included. The traffic and OpenAPI importers always write `verified: false`. |
| `scan` | Only facts that already exist (a replay confirms them), never facts it creates in the same write. |
| `llm` | Never. Every fact it creates or changes must be unverified, its own flag or the one it inherits. It cannot add to `corroboratedBy` either. |

A fact is a document or an object with a WASMS id inside one (an Observation). An `id` in an example, a literal, an extension or an external test link is part of the fact that holds it. A write that breaks a rule is refused whole, like a schema error.

## Consequences

- Observations from the HAR and Burp importers are not verified offline: their exchanges are only checked for contradictions. Replay by a scan, corroboration or a person verifies them. Evidence verifies Observations that were stated first (from a spec, or by hand) and then checked against captured traffic.
- A language model cannot leave a verified fact verified while changing it. It must set `verified: false`, and a person, a scan or `wasms verify` verifies the fact again. Such a change also waits for review ([ADR 0030](0030-review-rule.md)).
- `import` is not restricted, because folder import uses that source. If traffic and spec imports should be held to "never verifies" by the store as well, they need a source of their own, or folder import needs one.
