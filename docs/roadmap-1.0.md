# Roadmap to 1.0

WASMS 0.6.0 is a pre-release. This page says what 1.0 will promise, what is already settled for it, and what is still open. It is a plan and not part of the specification.

## What 1.0 means

From 1.0 on, a model that is valid stays valid for every 1.x version ([ADR 0004](decisions/0004-versioning.md)):

- **Models.** A 1.x version adds optional members, registry entries and object types. It does not remove or rename a member, make an optional member required, or change what a member means.
- **Closed lists.** A value list that is closed in 1.0 is not extended in 1.x, because a tool written for 1.0 may fail on a value it does not know. Lists that must grow are open from the start ([ADR 0037](decisions/0037-open-lists.md)).
- **Signatures.** The signature of an Interaction does not change. [`test-vectors/signatures.json`](../test-vectors/signatures.json) holds the proof.
- **Rule identifiers.** A lint or analysis rule keeps its identifier and its level. New rules can be added.
- **Schema addresses.** The schemas of a version stay at `https://wasms.dev/schemas/<major.minor>/`.

A tool may then state "reads WASMS 1.x" and be right for every later 1.x model, as long as it ignores members it does not know.

## What is settled

These decisions were made so that 1.0 needs no breaking change for them. All are additive to 0.6.

| Question | Decision | Record |
| --- | --- | --- |
| Can a request be built for an Interaction nobody has observed working? | A parameter can carry a `default`, and `materialize` builds from defaults. | [ADR 0033](decisions/0033-parameter-defaults.md) |
| Where does the intended authorization policy go? | `intendedAccess` on an Interaction, compared with what was observed. | [ADR 0034](decisions/0034-intended-access.md) |
| How does a tool know what an Interaction does? | `operation`: an action, an Entity and a scope. | [ADR 0035](decisions/0035-operations.md) |
| Is `protocol` a transport or a style? | Both, named apart in the protocol registry; an Interface can override the transport. | [ADR 0036](decisions/0036-transport-style-direction.md) |
| Where do webhooks and callbacks go? | Interactions with `direction: "outbound"`, which no tool sends. | [ADR 0036](decisions/0036-transport-style-direction.md) |
| Which lists are closed for good? | Methods, Shape Kinds and HTTP parameter locations are open. The lists that code decides by are closed. | [ADR 0037](decisions/0037-open-lists.md) |
| Is the address in the model the address to test? | No. It is a reference address, and a tool rebinds it. | [ADR 0038](decisions/0038-addresses-and-scope-rules.md) |
| How is a protocol added? | With a registry entry and a schema. | [ADR 0032](decisions/0032-protocol-registry.md) |

## What is open before 1.0

Each item needs a decision, and most need a record. They are ordered by how much they can break.

### 1. Rename `protocol`, or keep it

ADR 0036 keeps `protocol` and adds `style` and `transport` to its registry entry. The other choice is a breaking rename: `style` and `transport` as members of an Interface, and no `protocol`. It is cleaner for GraphQL over WebSocket, server-sent events and gRPC. It changes every model, every signature prefix and every tool.

Decide before 1.0, since it cannot be done after. The case for keeping `protocol` is that one word still selects one representation schema, and no model has needed more so far. Adding SSE and gRPC (item 4) is the test: if both fit as registry entries, keep it.

### 2. Conformance levels

A tool rarely needs the whole specification. Three named subsets would let a tool say what it reads and writes, and let a model say what it holds:

| Level | Question it answers | Object types |
| --- | --- | --- |
| **Surface** | What can be requested, and how? | Application, Target Scope, Interface, Interaction (without Observations), Shape, Auth Scheme |
| **Behaviour** | Who can do what, and how is a session made? | Surface, and Role, Principal, State, Context, Entity, Workflow, Control, Technology, and the Observations of an Interaction with their evidence |
| **Assessment** | What was tested, and what was found? | Behaviour, and Engagement, Finding |

Open: whether a level is only a list of object types or also of members (for example `intendedAccess` and `operation` at the behaviour level), whether the lint levels `mapped` and `scan-ready` map onto them, and whether a model declares its level. A conformance suite per level follows from the answer.

### 3. Hosts that differ by tenant

One Target Scope has one `baseUrl`. An application at `{tenant}.example.com` needs a Target Scope per tenant, or one tenant at a time by rebinding ([ADR 0038](decisions/0038-addresses-and-scope-rules.md)). A host template with a variable is the likely answer. It touches `urlRegex`, materialization and scope matching ([issue 77](https://github.com/ryarmst/The-Orchestrator/issues/77)).

### 4. Server-sent events and gRPC

Both should be registry entries with a schema ([issues 75](https://github.com/ryarmst/The-Orchestrator/issues/75) and [74](https://github.com/ryarmst/The-Orchestrator/issues/74)). SSE needs a decision on where a connection ends and an event begins, which WebSocket shares ([issue 55](https://github.com/ryarmst/The-Orchestrator/issues/55)). gRPC needs a transport entry and probably a Shape Kind for Protobuf messages, which can start as `x-protobuf`. Neither has to ship in 1.0. Both have to be shown to fit without a breaking change.

### 5. Publishing the schemas

Every document names `https://wasms.dev/schemas/0.6/…`. Nothing is served there yet; tools use the schemas bundled in `@wasms/core`. Before 1.0: serve the schemas and registries at that address, keep every released version there, and decide whether registries are versioned with the schemas or on their own.

### 6. Migration from 0.6 to 1.0

`wasms migrate` takes 0.5 models to 0.6 ([guide](migration-0.5.md)). It needs a 0.6 to 1.0 step. If item 1 keeps `protocol`, the step only changes the `$schema` addresses. Test vectors for the migration belong with it.

### Smaller questions

- The explorer has no forms for `default`, `intendedAccess`, `operation`, `direction` and `transport`; they are edited as JSON.
- An outbound Interaction says nothing of retries, source addresses or the order of deliveries.
- `effect` is closed. Whether it takes `x-` terms later is left open on purpose ([ADR 0037](decisions/0037-open-lists.md)).
- The importers do not write `operation` or `default`. Both can be derived from traffic in many cases.

## What 1.0 does not wait for

The Burp extension (M8), new importers and new analysis rules can come in any 1.x version. So can new registry entries.
