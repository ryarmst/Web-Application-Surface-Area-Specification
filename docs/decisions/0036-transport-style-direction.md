# ADR 0036: Transport, style and direction

- Status: Accepted
- Date: 2027-01-01
- Builds on: [ADR 0016](0016-protocols.md) (protocols), [ADR 0032](0032-protocol-registry.md) (protocol registry), [ADR 0008](0008-interaction-signatures.md) (signatures), [ADR 0024](0024-request-templates.md) (request templates)
- Issue: [The-Orchestrator 76](https://github.com/ryarmst/The-Orchestrator/issues/76)

## Context

`protocol` answers two questions with one word. `websocket` says how messages travel. `rest`, `graphql`, `soap` and `document` say how the API is styled, and all four assume one HTTP request with its response. GraphQL over WebSocket has a style and a transport that the word cannot name together. Server-sent events and gRPC will need the same distinction.

Every Interaction was also a request to the application. The requests that an application sends had no place: a webhook delivery, a callback after a payment, a fetch of a URL that a user supplied. They are surface area, and they are where SSRF, missing webhook signatures and replayed callbacks are found.

Code asked "is this an HTTP request" with lists of protocol names written by hand.

## Decision

### Transport and style are members of a protocol's registry entry

Each entry of `registry/protocols.json` has:

- `style`: a term of the new `registry/protocol-styles.json` (`rest`, `graphql`, `soap`, `document`, `messages`).
- `transport`: the default, a term of the new `registry/transports.json` (`http`, `websocket`).
- `transports`: the transports an Interface of the protocol can use, the default first.

| Protocol | Style | Transport | Allowed |
| --- | --- | --- | --- |
| `rest` | `rest` | `http` | `http` |
| `graphql` | `graphql` | `http` | `http`, `websocket` |
| `soap` | `soap` | `http` | `http` |
| `document` | `document` | `http` | `http` |
| `websocket` | `messages` | `websocket` | `websocket` |

Both lists are registries, so `sse` or `http2-grpc` is a new entry and no schema change. `npm run generate` refuses an entry that names a style or transport outside them, writes `schemas/primitives/transport.json`, and adds the members to the generated `ProtocolInfo`.

### An Interface can name its transport

`Interface.transport` overrides the protocol's default. `WASMS-L024` (error) reports a value that the protocol's `transports` do not list. An Interface with an `x-` protocol may name any transport, registered or `x-`.

A GraphQL representation already had `transport` for one operation (0.6). It stays, and it wins over the Interface: `transportOf(interaction, interface)` in `@wasms/core` returns the representation's, then the Interface's, then the protocol's default.

Requests are rendered over `http` only. `materialize` reports GraphQL over WebSocket with the diagnostic `unsupported-transport` and builds nothing. Before, it built an HTTP request for such an operation.

`effectiveMethod` now asks the registry whether the transport is `http`, in place of a list of protocol names.

### An Interaction has a direction

`direction` is `inbound` (the default: a client sends the request to the application) or `outbound` (the application sends it to another party).

For an outbound Interaction:

- **The representation describes the request that the application sends.**
- **`interfaceRef` names an Interface of the receiving side.** Its Target Scope is the receiver: a third party's address, or a placeholder for an address that a user or a tester chooses. A tool that listens for the request rebinds the placeholder's `baseUrl` ([ADR 0038](0038-addresses-and-scope-rules.md)). An Interface holds Interactions of one direction.
- **`triggeredBy` lists the inbound Interactions that cause it.**
- **An outcome can name it.** `outcome.outboundRef` on an Observation of the causing Interaction says that this request led to that outbound request. This is the decision of issue 76: an outbound request is an outcome of the Interaction that causes it.
- **An Observation of it** records a delivery that was seen, for example on a listener. Its `stateRef` is the State whose request caused the delivery.

**No tool sends an outbound Interaction.** `materialize` returns the diagnostic `outbound` and no slots. `render_request` of `wasms mcp` refuses, and the explorer's Composer does not offer it. Lint leaves it out of `WASMS-L204` (safety) and `WASMS-L209` (no working request), and the analysis does not count it as state-changing.

**Lint.** `WASMS-L023` (error): `triggeredBy` on an inbound Interaction, `triggeredBy` that names an outbound Interaction, `outboundRef` that names an inbound one, or an Interface with Interactions of both directions. `WASMS-L211` (scan-ready): a Workflow step or an Auth Scheme's `sessionCheck` names an outbound Interaction, so a tool would have to send it.

### Signatures

The transport is not part of a signature. The direction is: the signature of an outbound Interaction starts with `outbound `, and an inbound one is as before. So no existing signature changes, and a captured request to the application never matches a request that the application sends.

## Consequences

- No existing model changes meaning. The five protocols keep their names, and their entries gain three members.
- The direction of a WebSocket message (`representation.direction`: `client-to-server`, `server-to-client`) is a different thing and stays. A server-to-client message is part of a connection that the client opened, so its Interaction is inbound.
- Still written by hand: the checks for "a plain HTTP request with a method, a path and HTTP parameters" (`rest` or `document`) in lint, `@wasms/materialize` and the explorer. They ask about the shape of the representation, not about the transport, and `graphql` and `soap` are `http` too.
- The address of a receiver that a tester supplies is a Target Scope placeholder. A variable such as `$listener.url` is not part of the expression grammar.
- What is not decided: retries, source addresses and the order of deliveries. A `description` holds them for now.
- The explorer showed `direction`, `triggeredBy` and `transport` in the JSON editor only at first. Its forms edit them now: `transport` is offered where the protocol lists more than one, and `triggeredBy` offers inbound Interactions only.

## Alternatives considered

- **Rename `protocol` to `style` and require `transport`.** Cleaner, and it breaks every model and every tool. [roadmap-1.0.md](../roadmap-1.0.md) lists it as open before 1.0.
- **An object type of its own for outbound requests.** It would repeat the representation, parameters, Shapes and Observations of an Interaction.
- **Outbound requests only as outcomes, with the request described inline.** One webhook that several Interactions cause would be described several times, and it could have no Observations of its own.
- **Direction on the Interface.** It is what the lint rule enforces in effect. On the Interaction, each document says by itself that it must not be sent, which is the property tools depend on.
- **A note at scan-ready level on every outbound Interaction.** It would be reported for every correct model. The note is given where an outbound Interaction is used as a request to send.
