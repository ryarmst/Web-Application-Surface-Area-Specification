# Changelog

WASMS stays at 0.x, and may break compatibility, until 1.0, which marks the first real deployment. From 1.0 on, minor versions are additive only, and a removal needs a deprecation in one minor version and a migration script in the next major ([ADR 0004](docs/decisions/0004-versioning.md)).

## 0.6.0 (unreleased)

A clean break from 0.5. `wasms migrate` converts 0.5 graphs ([docs/migration-0.5.md](docs/migration-0.5.md)). The reasons for each change are recorded in [docs/decisions/](docs/decisions/).

### Structure
- `@wasms/materialize`: a template has `sendable`. When no request can be built (an outbound Interaction, a protocol or transport without a renderer), it is false and the stand-in request has the address `about:invalid#not-materialised` in place of the Target Scope's base address, so a tool that ignores the diagnostic sends nothing to the application.
- Identifiers are type-prefixed ULIDs (`int_01J…`, `shp_01J…`). Hierarchical `acme:store:…` ids and slugs are no longer accepted as references.
- References point from child to parent only (`applicationRef`, `interfaceRef`). Applications no longer list their contents, and Data Model documents are gone.
- Every document carries a versioned `$schema` URL (`https://wasms.dev/schemas/0.6/<path>`).
- Every top-level document requires `name` and compact `provenance` (`origin`, `verified`, `confidence`). Schemas check structure only; completeness is reported by the linter's readiness levels.
- `formType` became `protocol`, and `schemas/forms/` became `schemas/protocols/`.
- Export layout: type folders, files named by id, a generated `index.md`. Change history is never exported.

### Behaviour
- Observations gain a `response` block (status, content type, body Shape, signature criteria), `fieldAccess` (field-level authorization), `controlRef`, `contextRefs` and `evidence`. Outputs are named extractions with a `from` location.
- Dispositions add `rate-limited`, `redirected`, `blocked` and `partial`.
- Inputs carry their value source directly: `literal`, `expression`, `computed`, `roleRelative`, `generated`, `fuzz`, `external` or `variable`. Observation `when` was removed.
- A Workflow step can be a computation: `computed` in place of `interactionRef` or `workflowRef`, with its result in `$steps.<stepId>.outputs.value` ([ADR 0028](docs/decisions/0028-computation-steps.md)). New lint rule `WASMS-L020`, and four more computed functions: `add`, `replace`, `base64-decode` and `url-decode`.
- One runtime expression grammar (`$steps.login.outputs.token`, `Bearer {$session.accessToken}`); `literal` is never interpolated.
- States gain `establishedBy` (a login Workflow), `session` rules and `authSchemeRef`. Contexts (tenant, MFA, feature flags) are separate labels.
- New objects: AuthScheme (including OAuth 2.0 metadata), Context, Control (WAF, rate limiter, bot defence, with selectors, exemptions, bypasses and observed rate limits).
- Findings have `kind: behavior | vulnerability`, target and evidence references, an external key, a lifecycle status, severity and CWE/OWASP/ASVS classifications.
- Technologies are objects: a product with what gave it away (`indicators`) and where it applies (`appliesTo`), down to one parameter. They replace the `technologies` lists on Applications and Interfaces, and `Control.technology` becomes `technologyRef` ([ADR 0029](docs/decisions/0029-technologies.md)). `technologiesOf` in `@wasms/core` lists those of an Interaction. There is no migration from earlier 0.6 drafts.
- Engagements hold a test's dates and scope rules, apart from the model they cover. `reviewStatus` and `WASMS-A010` are removed, and a Target Scope's `excludes` means URLs that are dangerous in any test ([ADR 0027](docs/decisions/0027-engagements.md)). There is no migration from earlier 0.6 drafts: delete `reviewStatus`.
- Evidence: HAR 1.2 exchanges, addressed by sha256 and stored as captured unless the importer asks for redaction ([ADR 0022](docs/decisions/0022-evidence-redaction-optional.md)).
- Interaction identity is a per-protocol signature; duplicates on one Interface are a lint error.

### On the way to 1.0
- A parameter can carry a `default`: a value that makes a normal, working request, with exactly one of `literal`, `expression`, `computed`, `roleRelative` and `generated` ([ADR 0033](docs/decisions/0033-parameter-defaults.md)). `materialize` without an Observation fills the parameters from their defaults, marks the template with `source.basis: "defaults"` and reports a required parameter without one as `no-default`. Every template now has `source.basis`. New lint rules `WASMS-L022` (a literal default that does not fit its Shape) and `WASMS-L209` (no working request can be built). `core/variable.json` takes its value sources from `meta/value-source.json` and accepts what it did before.
- An Interaction can state who should be able to use it: `intendedAccess`, a list of `{ who, access, objects?, basis?, note? }` rules for a Role, for `anyone` or for everyone who is `authenticated` ([ADR 0034](docs/decisions/0034-intended-access.md)). New analysis rules `WASMS-A017` (observed access that is not intended) and `WASMS-A018` (intended access that was denied), lint rule `WASMS-L109` (rules that contradict each other), and a `!` marker in `wasms matrix`. `@wasms/core` exports `intendedAccess`, `accessMismatches`, `objectOwnership` and `isAnonymous`.
- An Interaction can say what it does: `operation` with an `action` from the list of `Outcome.effect`, an `entityRef` and a `scope` of `instance` or `collection` ([ADR 0035](docs/decisions/0035-operations.md)). The list is now `schemas/primitives/effect.json`, which `core/outcome.json` refers to. New lint rules `WASMS-L110` (an action that contradicts `safety`) and `WASMS-L210` (no allowed Observation shows the stated action). `@wasms/core` exports `operationPhrase` and the types `Operation` and `Effect`.
- Transport, style and direction ([ADR 0036](docs/decisions/0036-transport-style-direction.md)). Each entry of `registry/protocols.json` gains `style`, `transport` and `transports`, with the new registries `transports` and `protocol-styles` and the generated `schemas/primitives/transport.json`. An Interface can name a `transport` that its protocol allows (`WASMS-L024`), as for GraphQL over WebSocket, which `materialize` now reports as `unsupported-transport` where it built an HTTP request before. An Interaction has a `direction`: an `outbound` one is a request that the application sends (a webhook, a callback), on an Interface of the receiving side, with `triggeredBy` and an outcome's `outboundRef` linking it to its cause. No tool sends it: `materialize` answers `outbound`. Its signature starts with `outbound `, and no existing signature changed. New lint rules `WASMS-L023` and `WASMS-L211`. `@wasms/core` exports `transportOf`, `isOutbound` and `TRANSPORTS`.
- Open lists ([ADR 0037](docs/decisions/0037-open-lists.md)). An HTTP method is any token in upper case, so `PROPFIND`, `QUERY` and `PURGE` are valid. A Shape `kind` and the `in` of an HTTP parameter accept `x-` names. Tools keep what they do not know: `materialize` leaves out a parameter in an `x-` location and reports `unknown-location`, and the new lint rule `WASMS-L212` notes each such value. `effect`, `disposition`, `safety` and the other lists that code decides by stay closed, and the record says why.
- Explorer: forms for these members. An Interaction's form has **Operation** (action, Entity, scope), **Direction** with **Triggered by** for an outbound one, and **Intended access**, a list of rules. A parameter has a **Default** (a literal, an expression or a role-relative value; a computed or generated default is shown and kept). An Interface has **Transport** where its protocol lists more than one. A parameter location and a Shape Kind take an `x-` name. The Surface table has a **What it does** column and marks outbound Interactions. The Matrix shows the intended access in each cell and marks a cell whose Observations contradict it, with the comparison that `wasms matrix` and `WASMS-A017` use.
- Importers: `wasms import har|burp|openapi` writes an `operation` for a `rest` Interaction whose path ends in a path parameter that has an `entityRef` (`read`, `update` or `delete` of one instance), and for the `GET` and `POST` on the path before it (`read` and `create` in the collection). Nothing is written without that Entity, so a first import writes none, and an operation that is there is never replaced ([ADR 0035, amendment](docs/decisions/0035-operations.md), [packages/import/README.md](packages/import/README.md#what-an-import-produces)). `@wasms/import` exports `inferOperation` and `inferOperations`.
- A rule of `intendedAccess` can carry `provenance` of its own, so a rule says whether a person, the application's documentation or a tool wrote it ([ADR 0034, amendment](docs/decisions/0034-intended-access.md)). `WASMS-L103` reports an inferred rule that nobody verified. The store holds such provenance to the write rules: a language model cannot write a rule as verified, as a person's or as accepted, and its change to a rule that is verified or a person's waits for review with the Interaction. `propose_changes` marks a rule that it adds to an existing Interaction as `inferred` by `llm`. The explorer shows a rule's provenance and keeps it.
- The model describes the application at a reference address ([ADR 0038](docs/decisions/0038-addresses-and-scope-rules.md)). No schema changes. A tool that tests another deployment rebinds each Target Scope's `baseUrl` by id or name. `urlRegex` and `excludes` say what belongs to the application, not what may be tested; limits on a test belong to the Engagement and to the tool. Name a Target Scope by its role: the new lint rule `WASMS-L213` notes one named after its address.

### Protocols
- New `document` protocol for HTML-serving Interfaces, with a `client` block (framework, CSP, routes, storage, postMessage listeners, DOM sinks, bundles).
- Full GraphQL and SOAP representations; REST gains a `discriminator` for RPC-style endpoints.
- Scanner safety: Target Scope `excludes`, Interaction `safety` and `doNotFuzz`, Workflow `teardown`, parameter insertion hints, external test links.
- Protocols are entries of `registry/protocols.json` ([ADR 0032](docs/decisions/0032-protocol-registry.md)): the representation schema, the parts of the signature, the parameter lists, the operation label and whether a request is rendered. `npm run generate` writes `schemas/protocols/protocol.json`, the protocol branches of `schemas/core/interaction.json` and the `Protocol` type from it. `@wasms/core` exports `PROTOCOLS`, `PROTOCOL_REGISTRY`, `protocolInfo`, `declaredParameters`, `isProtocolName` and `SENDABLE_PROTOCOLS`. The schemas accept what they accepted before, and no signature changed ([test-vectors/signatures.json](test-vectors/signatures.json)).
- A custom (`x-`) protocol can name the members that make its signature in `representation.signature`, so an edit to another member keeps the Interaction's identity. New lint rule `WASMS-L021` for a name that is not a member. The explorer creates an Interface with a custom protocol name, and a `no-fit` decision of `map_traffic` takes one ([docs/protocols.md](docs/protocols.md#custom-protocols-x-)).

### Shapes
- Kinds use short names (`"kind": "uuid"`), and a generated dispatcher (`schemas/kinds/shape.json`) validates inline and standalone Shapes in any JSON Schema validator.
- Shapes are inline by default; standalone Shapes are for reused types and data-flow keys.

### Registries and tooling
- Vocabulary registries in `registry/` (semantics, standard flows, finding codes, credential, auth scheme, control and client-trait types, context dimensions, sink types, technologies, encodings, computed functions). Unknown terms are allowed; the linter suggests registered ones.
- New `@wasms/core` package (types, ids, validator, graph index, linter, signatures, expressions, evidence) and `@wasms/cli` (`wasms validate | lint | analyze | matrix | materialize | index | migrate | new-id | rules | serve`).
- Lint rules have ids (`WASMS-Lnnn`) and are documented in [docs/lint-rules.md](docs/lint-rules.md).
- Analysis rules (`WASMS-A001` to `WASMS-A016`, without `A010`, [docs/analysis-rules.md](docs/analysis-rules.md)): heuristics for likely problems such as privilege inversion, access to another user's data without a Finding, state-changing Interactions without a negative test, evidence that contradicts its disposition and stale evidence. Each result has a confidence and can be suppressed with a reason in the model's `.wasms/suppressions.json`. `analyzeGraph` in `@wasms/core`, and `wasms analyze`, which exits `1` only with `--strict`.
- Glossary concepts in [docs/glossary.json](docs/glossary.json) (disposition, signature, provenance, State and Context, sessions, value sources and others), shown with the generated type, rule and vocabulary entries in the explorer's Glossary.
- Examples: the Acme Store SPA, a GraphQL API, a SOAP service and an OAuth authorization-code flow.

### Fixes from the implementation review
Found by a second model's review of the merged 0.6 work; each has a regression test.
- Validation: a value-source conflict (for example both `literal` and `expression`) was accepted with no error; an invalid result now always carries an error. A response header may no longer give both `shapeRef` and `shape`; GraphQL `headers` must be `in` header or cookie.
- Lint: recorded data (`literal`, `examples`, `attributes`, `extensions`, `x-`) is no longer inspected. `WASMS-L011` covers inline secret Shapes and credential literals in State request inputs. Control and Auth Scheme `type` are checked against their registries. `$steps`, `$vars` and `$session` are checked in `computed` arguments and Criteria. New `WASMS-L017`: `$steps` outside a Workflow. Observation provenance is checked by `L103`/`L206`. `wasms lint` checks evidence references against `evidence/`.
- Expressions: only a single `$name…` token is a bare expression, so `$100 for {$vars.item}` is a template; the JSON Pointer `/` selects the `""` member (RFC 6901).
- Signatures: a REST request with a content type on a body-carrying method includes it in its signature before body parameters are modelled.
- Path inference no longer fails on malformed percent-encoding and leaves `v10`, `sha256` and similar segments literal.
- Controls with `methods` match SOAP (always POST) and GraphQL (POST by default) Interactions.
- Evidence: retention trims request and response bodies independently, by UTF-8 bytes; `truncated` may list both. Redaction is opt-in.
- Schemas: `input.json` and `binding.json` reference `meta/value-source.json` instead of copying it. The `concat` computed function was removed (templates join values).
- OAuth example: the token and callback Observations no longer use `$steps`; the Workflow passes those values through `bindings`.
- Transformer: literal values that look like placeholders are encoded normally; unresolved cookies read as placeholders; cookie values are not percent-encoded; `roleRelative` without an Entity or Shape is reported instead of guessed.
- CLI: `wasms validate` and `wasms lint` report an evidence file that is not JSON instead of stopping (`loadEvidence(root, problems)`), and `wasms analyze` lists unreadable files and refuses unknown options. `wasms validate` counts problems per folder. Explorer: GraphQL and SOAP matrix cells no longer open the REST composer; bare roots such as `$statusCode` are stored correctly.
- Types: `types.fixtures.ts` and `types.test.ts` check one typed example document per type against the hand-written types and the schemas.
- The Pages workflow builds before testing.

### Scanner integration
Changes that let a separate scanning engine and orchestrator use a WASMS graph ([TODO-http-engine-integration.md](TODO-http-engine-integration.md)).
- New disposition `unauthenticated`: refused because no valid session was presented, as distinct from `denied`. The Anonymous Observations of "Get my profile" in simple-spa and oauth-flow now use it.
- Auth Schemes gain `sessionCheck` (a request and Criteria that tell an expired session from a denial), `unauthenticatedSignature`, `rotation` on session identifiers, and `companionTokens` for values such as CSRF tokens. New lint rule `WASMS-L208`: a Workflow-established State whose Auth Scheme has no session check. `WASMS-L202` now also covers `unauthenticated` Observations, and `WASMS-L015` checks a session check's `observationRef`.
- GraphQL representations gain `arguments`: values written inline in the document, located by field path and argument name, usable as parameters.
- Criteria have a defined, portable grammar ([docs/criteria.md](docs/criteria.md), [ADR 0025](docs/decisions/0025-portable-criteria-and-vectors.md)), and `@wasms/core` evaluates them (`evaluateCriterion`). New lint rule `WASMS-L018` reports invalid Criteria.
- `@wasms/core` implements every registered computed function (`computeValue`), with exact rules for bytes, encodings and randomness in [docs/expressions.md](docs/expressions.md).
- Expressions resolve only own members and canonical array indexes, match header and cookie names without regard to case, and write non-string values into templates as canonical JSON.
- Shared test vectors in [`test-vectors/`](test-vectors/README.md) for Criteria, expressions, computed functions, canonical JSON (RFC 8785) and evidence hashing.
- Evidence: Exchanges can reference a wire record (`wireRef`, `schemas/evidence/wire.json`) holding exact bytes or HTTP/2 frames, and record `batch` timing for synchronised sends ([ADR 0023](docs/decisions/0023-wire-evidence.md)).
- New package `@wasms/materialize` and command `wasms materialize`: an Interaction becomes an engine-neutral request template with a slot and locator chain for every value ([docs/materialization.md](docs/materialization.md), [ADR 0024](docs/decisions/0024-request-templates.md)).
- Observations and Findings gain `detection` (tool, job, test case, parameter, payload) for results written back by scans ([docs/findings.md](docs/findings.md#write-back-from-scans)).

### Explorer and editor
The explorer became an editor (milestone M7, phases E0 to E5 in [notes/archive/explorer-plan.md](notes/archive/explorer-plan.md)).
- A workbench with a Model Explorer, a Surface Table, a graph (overview, focus, Workflow sequence, auth chain and data flow, with authorization, workflow, validation, provenance and review lenses, and SVG and PNG export), the authorization matrix, a request composer for REST, document, GraphQL and SOAP Interactions, a Validator and an Inspector.
- Editing: inline and bulk edits, purpose-built editors, create and delete with reference warnings, quick capture of exchanges, a Criterion tester and evidence diffs. Edits are kept in the browser, or saved to model folders by `wasms serve`, which also manages applications and reloads files changed on disk.
- `wasms analyze` and the Validator run the analysis rules; suppressions are kept per application in `.wasms/suppressions.json`.
- A Glossary of concepts, object types, rules and vocabulary terms, with definitions on hover.
- `@wasms/core`'s `Graph` gains a reference index (`references()`, `edgesOf()`).

### Store and importers (M5)
- New package `@wasms/store` and command `wasms store`: a SQLite store holding many applications. Every write is a changeset with its source and actor; each document has a revision history; changesets can be reverted, or held pending and then accepted or rejected. Folder import and export are lossless for the current state, and evidence and wire records are stored by hash ([packages/store/README.md](packages/store/README.md)).
- Evidence retention (S3): the store records which document and Observation refers to which exchange (`evidence_links`, store schema 2, migrated from 1 on open), and `wasms evidence purge [--app <slug>] [--dry-run]` applies ADR 0006's policy: duplicates leave their Observation in one changeset, then exchanges, wire records and files nothing holds are removed.
- New package `@wasms/import` and command `wasms import har|burp <file> --app <slug>`: HAR 1.2 and Burp XML traffic become Interfaces, Interactions with inferred path templates and inline Shapes, States attributed through session identifiers, and Observations with evidence, as one `import` changeset (or a folder with `--out`). Re-import adds evidence instead of duplicates ([packages/import/README.md](packages/import/README.md)). The explorer's quick-capture matching moved to `@wasms/core`, and `inferPathTemplate` recognises ids such as `ord_7c1f00a1`.
- Serving a store (S2): `wasms serve --store <dir> [--app <slug>]`, or `wasms serve` alone for `$WASMS_STORE` or `.wasms/store`, serves a store's applications beside or instead of a workspace folder. The explorer gains a `store` backend: each save is one changeset with source `explorer` (schema-invalid documents are refused as for folders), the Inspector's **History** tab lists a document's revisions with diffs and reverts a changeset, and the **Changes** view is the review queue for pending changesets, with diffs, conflicts and forced accept. Writes by other programs reload within a second. The store gains a `settings` table (store schema 3, migrated on open), `documentAt`, and the changeset's tool and status in `history` ([apps/explorer/README.md](apps/explorer/README.md#editing-a-store-with-wasms-serve---store)).
- Reviewing a changeset: the explorer says what it does in the model's terms, and single documents and Observations can be accepted, rejected or edited while the rest waits (`decideChangeset` in `@wasms/store`, `POST …/changesets/<id>/decide` in `wasms serve`). Accepting over a conflict now replaces only the facts that are in the changeset.
- OpenAPI (S5): `wasms import openapi <file> --app <slug>` reads OpenAPI 3.0 and 3.1 (JSON or YAML) into Target Scopes, a `rest` Interface, Interactions, Shapes and Auth Schemes with origin `documented`. It matches Interactions already in the model by signature (from traffic, by hand or an earlier import) instead of duplicating them. `wasms export openapi <folder> | --app <slug>` writes the REST Interactions as OpenAPI 3.1 and lists what it leaves out ([packages/import/README.md](packages/import/README.md#openapi)).
- Offline verification (S5): `wasms verify <folder> | --app <slug> [--dry-run]` marks verified the Observations whose linked exchanges all pass their signature (except Observations with origin `observed`, which were recorded from those exchanges), and facts that two independent sources recorded. Provenance gains an optional `corroboratedBy` list. The store enforces provenance write rules: an `llm` write never leaves what it creates or changes verified, and a `scan` write may verify only facts recorded before it ([ADR 0026](docs/decisions/0026-offline-verification-and-write-rules.md)). WASMS-A001 and verification share one evidence judgement (`judgeEvidence`).
- Fixes from a second model's review of M5; each has a regression test.
  - Store: the changeset that created an application can no longer be reverted, which deleted the Application document. Write rules treat only objects with a WASMS id as facts, so an `llm` write cannot change `examples` or `extensions` of a verified document unnoticed, and a scan can link an external test to one; they also apply to reverts. A pin or wire record added to an exchange already stored is kept, for that application only. A purge rechecks each exchange as it deletes it. `wasms store export --clean` removes the folders of types the application no longer has, and `wasms store import --update` takes suppressions away with the folder's file.
  - Traffic import: session values given before sign-in are no longer credited to Anonymous, so requests after an unrecognised sign-in are Unattributed. A malformed chunk size in a Burp export no longer loops forever, large compressed bodies are kept compressed, and headers that are not media types no longer fail the import.
  - OpenAPI import and export: a security requirement that cannot be carried over is left out instead of becoming anonymous access. Media type ranges (`*/*`), request bodies that are not objects, circular references outside `components.schemas` and malformed references import; server variables without a default ask for `--base-url`; an absent `requestBody.required` means optional.
  - CLI and explorer: `wasms store` refuses unknown options and a `--limit` that is not a number, and `wasms verify` reports an unreadable evidence file. The pending count on **Changes** follows rejected and newly queued changesets, and diffs are worked out when opened.
- MCP server (M6, phase L1): new package `@wasms/mcp` and command `wasms mcp [<folder>...] [--store <dir>] [--app <slug>]`. A language model can search a model, read its authorization matrix and data flow, render sample requests, and read evidence, lint results and schemas. It sends no requests. Its answers include descriptions, applicable Controls and withheld fields, and point out a request that is not signed in, a value that does not fit its Shape, and a recorded value that is good only once.
- Writing through MCP (M6, phase L2): the tool `propose_changes` creates, edits and deletes objects of an application in a store, as one changeset. It mints ids, fills in provenance, and reports schema and lint errors without writing. `--read-only` leaves the tool out, and `--review all` holds every change.
- Review rule ([ADR 0030](docs/decisions/0030-review-rule.md)): the store holds an `llm` changeset that changes or deletes facts that are verified or that a person wrote, and refuses one that mixes these with other changes. A change to an Interaction's request is held when one of its Observations is such a fact, and a held change that a person accepted counts as that person's. `Store.apply` takes `expected` (the versions a write is based on) and `dryRun`.
- `wasms verify --app` no longer counts sources that a language model named as corroboration, or that recorded a fact before a model changed it, and an `llm` write cannot add to `corroboratedBy` ([ADR 0026](docs/decisions/0026-offline-verification-and-write-rules.md)).
- Accepting a pending changeset keeps what was added to its documents in the meantime, such as an Observation, and reports a conflict only when both changed the same fact.
- Explorer: a save no longer overwrites a document that another program or another tab changed in the meantime. It shows both versions and offers to save anyway or use the other version.
- `wasms serve`: the folder API takes a save as one `POST …/changes` with the versions it started from, as the store API does. It replaces `PUT` and `DELETE …/documents`.
- Schema validation reports a missing choice, such as neither `shape` nor `shapeRef`, as one error.
- `@wasms/core`: `shapeMismatch` and `shapeMismatches` say why a value cannot be one its Shape describes.
- `@wasms/materialize` exports `toRawRequest`, `toCurl` and `openSlots`, so a GraphQL or SOAP request can also be written out as text. `@wasms/core` exports `nameOf`, `operationOf`, `interactionSummary` and `authzCells`, moved from the explorer.

### Mapping traffic (M6, phase L3)
- `wasms import` recognises GraphQL, SOAP and JSON-RPC: one Interaction per operation, with its variables, inline arguments, elements and headers, and results under status `200` told apart by the GraphQL error or SOAP Fault. An Interaction in which an earlier import mixed all operations at one address is replaced when nobody has worked on it ([packages/import](packages/import/README.md)).
- Mapping checks `WASMS-M002` to `WASMS-M007` compare a model with the captured requests it was made from: whether each belongs to one Interaction, is modelled in full, and can be rebuilt ([docs/lint-rules.md](docs/lint-rules.md#mapping-checks-wasms-m002--wasms-m007)). `wasms import` and the `check` tool of `wasms mcp` report them.
- SOAP representations take `elementForm` (`unqualified` for child elements without a namespace) and `namespaces` (prefixes for `elementPath`). An element with parts has an object as its value, and a repeated one a list ([docs/protocols.md](docs/protocols.md#3-soap-protocol-soap)).
- `@wasms/materialize` writes values into the inline arguments of a GraphQL document. The diagnostic `graphql-argument-not-applied` now means that the document has no such argument.
- `wasms import`: a query or form parameter sent more than once is `repeatable`, `null` values of JSON fields are kept, and the Shape of a list covers all its items, not only the first.
- Explorer: the **Review** board lists facts that no person has looked at, one card per document with the traffic behind it. Questions from agents, failed mapping checks and uncertain facts come first. A person accepts a card, edits it or sends it back with a comment.
- Explorer fixes ([The-Orchestrator issue 78](https://github.com/ryarmst/The-Orchestrator/issues/78)): each mark in a matrix cell selects its own Observation; an error in a view or pane stays there; `Ctrl+S` works while typing in a table cell; a second save waits for the first; the graph fits with a margin; State columns with similar names can be told apart; the JSON editor is legible in the dark theme; the Inspector starts as a rail in a narrow window.
- `wasms serve`: `GET /api/settings/<name>` answers 204, not 404, for a setting that is not set.
- `@wasms/core` exports `readGraphql`, `readSoap`, `readInputs` and `graphqlDocumentHash`. It now depends on `graphql`.

## Earlier versions

These entries were reconstructed from the git history in December 2026 and are approximate.

### After the first constructor run on a server-rendered application
- Auth Schemes describe CSRF defences: `csrf` (defences, required headers, what a refused request looks like, exempt Interactions), `alsoAcceptedAs`, `issuedByRefs` and `boundTo` on companion tokens, and `cookie` attributes such as `SameSite` on session identifiers ([docs/auth-schemes.md](docs/auth-schemes.md#csrf-defences-csrf)). `WASMS-A016` reports exempt Interactions, and sessions that only `SameSite` protects. Request templates and `wasms mcp` pass them on.
- `document` representations take a `discriminator`, as `rest` does, and it is part of their signature. The importer and the explorer's capture set it for requests that ask for another method (`_method=delete`), and match requests to Interactions by it ([docs/protocols.md](docs/protocols.md#5-document--browser-surface-protocol-document)).
- `wasms import` finds anti-CSRF tokens that come from a page, and cookie attributes.
- `wasms import har` takes the State of each entry from a `.context.jsonl` file beside the capture, and `--state <name>` names it for a whole file. A visitor's session no longer ends up under Unattributed when the recording says whose it was.
- `wasms import` reads words in paths that name a thing, such as the project in `/projects/shop/issues`, as values of one parameter once their siblings show it, with an Observation for each. It combines the Interactions of earlier imports accordingly. It no longer takes a page such as `/issues/new` for an issue ([README](packages/import/README.md#what-an-import-produces)).

### Fixes from the agent mapping experiment
- `Interface.defaultSignatures` accepts every disposition, including `unauthenticated`, which the docs and `WASMS-L202` already described. Its keys now reuse `primitives/disposition.json`.
- `wasms materialize` writes an XML input path ending in `@name` as an attribute of its element, and keeps that element's text. Previously `…/wsse:Password/@Type` became a `<@Type>` child and the password value was dropped.
- `$request` documents and validates its members: `.method`, `.url`, `.path` (no query string), `.body`, `.header.<name>`, `.cookie.<name>`, `.query.<name>`. `$response` has `.status`, `.body`, `.header.<name>`, `.cookie.<name>`. An unknown member is `WASMS-L010`.
- New rule `WASMS-L019`: a secret value written anywhere in a document outside a recorded `response`, including descriptions. `wasms lint --secrets <file>` supplies known values; well-known token formats (JWT, private key, AWS key id, `whsec_`, `sk_live_`/`sk_test_`, GitHub and Slack tokens) are always checked.

### Agent quick start
- `wasms init <folder> --name <name> --url <base URL>` starts a model folder: the Application, one Target Scope with a pattern made from the address, one Interface (`--protocol`, `rest` by default) and an Anonymous State. It refuses a folder that is not empty, and `--store` also creates the application in a store.
- [docs/agent-mapping.md](docs/agent-mapping.md) describes three ways to have an agent map an application: any MCP client, Claude Code with a skill, and files only. `agent/` holds the skill, an example `.mcp.json` and `AGENTS.model.md`, the rules for an agent that writes a model folder by hand.
- The Observation example in [docs/authoring.md](docs/authoring.md) used `response.statusCode`, which the schema refuses. It is `response.status`.

### 0.5.0 (2026-07-29)
- Shape Kinds as separate schemas under `schemas/kinds/`, referenced by URL.
- Encoding registry (`registry/encodings/`).
- Reworked example and docs.

### 0.4.0 (2026-07-27)
- Protocol forms reorganised (`schemas/forms/rest`, `graphql`, `websocket`) under `formType`.

### 0.3.0 (2026-07-21 to 2026-07-27)
- First-class Workflow objects (Arazzo-inspired steps over Interaction ids).
- First-class Role and Principal objects with ownership ([ADR 0001](docs/decisions/0001-workflows-and-roles.md)).
- Graph objects composed by references only; the explorer app and REST transformer.

### 0.2.0 (2026-07-21)
- Initial public schemas: core objects, primitives, REST/GraphQL/WebSocket forms, docs.
