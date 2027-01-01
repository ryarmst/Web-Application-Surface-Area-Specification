# ADR 0032: Protocols are entries of a registry

- Status: Proposed (built on a branch, 2027-01-01; not yet accepted by Ryan)
- Date: 2027-01-01
- Builds on: [ADR 0016](0016-protocols.md) (protocols), [ADR 0008](0008-interaction-signatures.md) (signatures), [ADR 0014](0014-vocabularies.md) (registries)
- Issue: [The-Orchestrator 71](https://github.com/ryarmst/The-Orchestrator/issues/71)

## Context

Object types, Shape Kinds and vocabularies are data in `registry/` and `schemas/kinds/`, and `scripts/generate.mjs` derives schemas and code from them. Protocols were not. The five names were written by hand in the enum of `schemas/protocols/protocol.json`, in the branches of `schemas/core/interaction.json`, in the `Protocol` type, and in lists and `switch` statements of `@wasms/core`, `@wasms/mcp` and the explorer. Adding a protocol meant finding about twenty places.

A custom protocol (`x-…`) had a signature made of its whole representation. Any edit changed the Interaction's identity, and the explorer and `wasms mcp` offered only the five names.

## Decision

**A protocol is an entry of `registry/protocols.json`.** Its schema is `schemas/registry/protocols.json`. An entry has:

- `name`, `title`, `description`, and `schema`, the schema of the representation.
- `signature`: the ordered parts of the signature after the protocol name. A part is a member (`field`), the first present of several members (`firstOf`), or a named `rule`.
- `parameters`: the members of the representation that hold parameter lists, each with the locations its parameters can have in `in`.
- `operationLabel`: the verb and the target of the short label in tables.
- `sendable`: whether `@wasms/materialize` renders a request.

**What needs code is named, not described.** Path normalisation, the REST content-type rule, the discriminators and the SOAP qualified name are rules with a name. The registry schema lists the names, and `@wasms/core` must have a function for each or it does not compile. The registry does not try to express them as data.

**The generator writes what depends on the list.** From the registry, `npm run generate` writes the enum in `schemas/protocols/protocol.json`, the branches of `schemas/core/interaction.json` that pick the representation schema, and `packages/core/src/generated/protocols.ts` with the `Protocol` type, the `PROTOCOLS` list and the entries as typed data. The other members of `core/interaction.json` stay written by hand.

**Code reads the registry where the answer is a list or a field.** `interactionSignature`, `operationOf`, the parameter lookup of lint and the analysis, the protocol choices of the explorer and `wasms mcp`, and the check for whether a request is rendered. Renderers, importers and the recognition of captured traffic stay code for each protocol.

**A custom protocol names its own signature.** When the representation of an `x-` Interaction has a `signature` member, a list of names of its members, the signature is the protocol name and those members as canonical JSON. Without it, the signature is the whole representation, as before. `WASMS-L021` reports a name that is not a member. The explorer and a `no-fit` decision of `map_traffic` accept an `x-` name.

## Consequences

- A protocol whose requests are not rendered or imported needs a schema, a registry entry and an example ([docs/protocols.md](../protocols.md#adding-a-protocol-to-the-specification)).
- The schemas accept the same documents as before. The signatures of the five protocols are unchanged: `test-vectors/signatures.json` holds the signature of every Interaction in `examples/`, computed before the change, and cases for each rule.
- The order of the entries is the order of the enum and of the choices in the explorer and `wasms mcp`.
- An Interaction with an `x-` protocol that already has a member called `signature` is now read differently. No example has one.
- The registry is loaded with the vocabularies in `registries`, but its entries have `name`, not `term`. The explorer's Glossary leaves it out.
- Still code for each protocol: `effectiveMethod`, the location of a parameter without `in`, `isStateChanging`, `readInputs`, the capture matchers, `@wasms/materialize` and `@wasms/import`. Phase L5 of [m6-plan.md](../../notes/m6-plan.md) is about those.
- An `x-` protocol still has no rendered request, and importers still do not match traffic to it. A stable signature is what matching would need first.
