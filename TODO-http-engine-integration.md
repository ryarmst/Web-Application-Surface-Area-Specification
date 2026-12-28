# TODO: WASMS integration with `http-engine`

WASMS-side work identified by the `http-engine` design review (`~/projects/http-engine/docs/design-review-2026-12-17.md`; "Review #n" below refers to its findings). Execution and orchestration stay outside WASMS ([ADR 0019](docs/decisions/0019-testing-boundary.md)): nothing here makes WASMS depend on one engine. Orchestrator work, including turning request templates into engine jobs, is tracked on the [Orchestrator's issues board](https://github.com/ryarmst/The-Orchestrator/issues).

## Done

- [x] **`unauthenticated` disposition** *(Review #2)*: in the enum, in `defaultSignatures`, and as `AuthScheme.unauthenticatedSignature`. The Anonymous Observations of "Get my profile" in simple-spa and oauth-flow use it. `WASMS-L202` covers it.
- [x] **Session check on `AuthScheme`** *(Review #2)*: `sessionCheck { interactionRef, observationRef?, successCriteria }`, with scan-ready rule `WASMS-L208` for Workflow-established States whose scheme has none. Both bearer-token examples have one.
- [x] **Session rotation and companion tokens** *(Review #1)*: `rotation` on session identifiers and `companionTokens` (`issuedIn`, `sendAs`, `appliesTo`, `rotation`).
- [x] **GraphQL inline arguments** *(Review #6)*: `arguments` with `fieldPath`, `argument` and `valuePath`.
- [x] **Wire evidence and batch timing** *(Review #11)*: wire records (`schemas/evidence/wire.json`), `Exchange.wireRef` and `Exchange.batch`, outside the hashed entry ([ADR 0023](docs/decisions/0023-wire-evidence.md)).
- [x] **Criterion grammar, evaluator and vectors** *(Review #7)*: [docs/criteria.md](docs/criteria.md), `evaluateCriterion` in `@wasms/core`, lint rule `WASMS-L018`, `test-vectors/criteria.json` ([ADR 0025](docs/decisions/0025-portable-criteria-and-vectors.md)).
- [x] **Shared vectors** *(Reviews #3, #11)*: canonical JSON (RFC 8785), exchange hashing and truncation, computed functions (implemented in `@wasms/core` as `computeValue`), expressions.
- [x] **Engine-neutral materialisation** *(Review #5)*: `@wasms/materialize` and `wasms materialize` produce `wasms-request-template/1` for `rest`, `document`, `graphql` and `soap`, with locator chains (including Shape encodings and nested Shapes), value kinds, `afterInsertion` for computed values, and all `roleRelative` candidates ([docs/materialization.md](docs/materialization.md), [ADR 0024](docs/decisions/0024-request-templates.md)).
- [x] **Write-back conventions** *(Review #10)*: `detection` on Observations and Findings, rules in [docs/findings.md](docs/findings.md#write-back-from-scans), and the simple-spa IDOR Finding as an example.

## Open

- [ ] **Redaction vectors.** `test-vectors/evidence.json` covers hashing and truncation but not redaction. Redaction rewrites JSON bodies with `JSON.stringify`, which keeps member order; decide whether redacted bodies should be written as canonical JSON before publishing vectors, so other languages can match.
- [ ] **GraphQL argument values.** A template records an Observation's value for an inline argument but sends the document unchanged (`graphql-argument-not-applied`). Rewriting argument literals needs a GraphQL parser in `@wasms/materialize`.
- [ ] **WebSocket materialisation.** Templates are not produced for `websocket` Interactions.
- [x] **Wire-record retention.** Apply ADR 0023's retention rule when the evidence store lands (M5). Done in M5 S3: wire records follow their exchange in `wasms evidence purge`.
- [ ] **Typed fixtures.** Add the new optional fields to `packages/core/src/types.fixtures.ts`.
