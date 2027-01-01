# ADR 0037: Which closed lists are opened

- Status: Accepted
- Date: 2027-01-01
- Builds on: [ADR 0014](0014-vocabularies.md) (vocabularies and `x-` terms), [ADR 0032](0032-protocol-registry.md) (protocol registry)
- Issue: [The-Orchestrator 73](https://github.com/ryarmst/The-Orchestrator/issues/73)

## Context

Registry vocabularies such as semantics and Auth Scheme types accept `x-` terms. Three lists in the schemas did not, and each refused something real:

| List | What could not be modelled |
| --- | --- |
| HTTP method | `PROPFIND` and the other WebDAV methods, `QUERY`, `PURGE`, methods an application invents |
| Shape `kind` | Protobuf, MessagePack, CBOR: only `opaque` was left, which loses the structure |
| Parameter `in` of `rest` and `document` | A location such as a trailer |

A list that is closed in 1.0 can only be opened by a new major version. So the question is asked for every closed list now.

## Decision

A list is opened where every tool can carry a value it does not know without doing something wrong. It stays closed where code must act differently for each value.

### Opened

- **HTTP method.** `schemas/primitives/http-method.json` accepts any token of RFC 9110 in upper case (`^[A-Z0-9!#$%&'*+.^_`|~-]+$`). The nine common methods are its `examples`. Upper case is required so that one method has one spelling. A method is a string to every tool: the signature takes it as it is, and `materialize` sends it. A method other than `GET`, `HEAD` and `OPTIONS` counts as state-changing unless `safety` says otherwise, as before, so an unknown method is treated with care (`WASMS-L204`). The OpenAPI export leaves out a method that OpenAPI has no operation for, and says so. `Control.appliesTo.methods` uses the same schema.
- **Shape `kind`.** A Kind named `x-…` is accepted and checked against `shape-base.json` only, so its own members are free. Tools keep the Shape. They cannot check a value against it or build one. `WASMS-L212` (scan-ready) says so.
- **Parameter `in`** of an HTTP parameter. A location named `x-…` is accepted. Tools keep the parameter and never send it: `materialize` leaves it out of the request and reports `unknown-location`, the OpenAPI export leaves it out, and `WASMS-L212` says so.

A misspelt value is still refused: `trailer` and `protobuf` are errors, `x-trailer` and `x-protobuf` are not.

### Kept closed

| List | Why |
| --- | --- |
| `effect` of an outcome and of `operation.action` | Lint, the analysis and test selection compare the values (`read` with `safe`, `delete` with `destructive`). An unknown effect could not be compared, and "what it does" would have no common meaning. `side-effect` and `state-change` cover what the list lacks. |
| `disposition` | The authorization matrix and rules `WASMS-A001` to `A018` decide by it. |
| `safety` | Tools decide by it whether a request may be sent. An unknown level would be sent or refused by guess. |
| `presence`, `access`, `objects`, `direction`, `origin` | Each is a small choice that code branches on. |
| Parameter `in` of `graphql`, `soap` and `websocket` | The location is part of how the renderer builds the message. A new location there is a change to the protocol, made in its schema. |
| Expression variables and `criterion.type` | They are a grammar. An unknown term cannot be evaluated. |
| `protocol` and `transport` | Already open: `x-` names ([ADR 0016](0016-protocols.md), [ADR 0036](0036-transport-style-direction.md)). |

## Consequences

- Every existing model is still valid: each list accepts what it accepted, and more.
- Types in `@wasms/core` follow: `HttpParameter.in` also takes `` `x-${string}` ``. `ShapeKind` already took any string.
- The explorer's forms take any method, and an `x-` name for a Shape Kind or a parameter location under **Custom (x-…)**. A value they do not list is shown and survives an edit. The Shape editor has no fields for the members of an `x-` Kind; the JSON editor does.
- A tool that switches on the method must have a default branch. The ones in this repository do.

## Alternatives considered

- **A registry for methods.** A method list changes outside WASMS (IANA), and a tool needs no description of a method to carry it.
- **`x-` methods only.** The method is a wire value. `PROPFIND` written as `x-propfind` would be wrong on the wire.
- **Opening `effect` with `x-` terms.** Possible later without breaking a model, when there is a case that `side-effect` with a description does not serve.
- **A mapped-level warning for `x-` Kinds**, as `WASMS-L102` gives for `x-` vocabulary terms. The value is not a mistake to fix before the model counts as mapped. It limits what tools can do, which is what the scan-ready level is for.
