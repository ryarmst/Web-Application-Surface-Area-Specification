# Web Application Surface Mapping Specification

WASMS is a JSON format for recording what a web application or API exposes and how it behaves for different users. A model is built from testing evidence, so it can record that an admin gets 200 from an endpoint and a customer gets 404, which interfaces sit behind a WAF, and how a session is established. Testers, scanning engines and language models read it; importers and test tools write to it.

Current version: **0.6.0** (pre-release). 0.6 is a clean break from 0.5; see the [CHANGELOG](CHANGELOG.md) and [migration guide](docs/migration-0.5.md).

## Main ideas

- A graph of small JSON documents with type-prefixed ULID ids (`int_01M8…`). Children point to parents.
- **Interfaces** have a protocol (`rest`, `graphql`, `soap`, `websocket`, `document`); **Interactions** are their capabilities, identified by a per-protocol signature.
- **Observations** record behaviour per **State** (an actor with a session): inputs and their value sources, the response and its signature, field-level access, and a disposition. Together they form the authorization matrix.
- **Workflows** sequence Interactions; login Workflows establish State sessions, so secrets and tokens never enter the graph.
- **Controls** (WAFs, rate limiters), **Findings** (behaviours and vulnerabilities) and redacted, content-addressed **evidence**.
- Every document carries provenance. Schemas check structure; a linter with stable rule ids reports errors and missing pieces.

WASMS is descriptive. OpenAPI and similar formats describe an intended contract.

## Repository

```text
schemas/           JSON Schemas (Draft 2020-12), versioned at https://wasms.dev/schemas/0.6/
  core/            Graph objects
  protocols/       Representations selected by protocol
  kinds/           Shape Kinds and the generated dispatcher
  workflows/       Workflows, steps, criteria
  evidence/        Stored exchanges
  meta/, primitives/
registry/          Vocabularies (semantics, finding codes, control types…) and the object-type table
examples/          Four complete models: simple-spa, graphql-api, soap-service, oauth-flow
packages/core      @wasms/core: types, ids, validation, graph, lint, signatures, expressions, evidence, migration
packages/cli       @wasms/cli: the wasms command
packages/rest-transformer   Builds raw HTTP requests from rest and document Interactions
apps/explorer      Read-only browser explorer: graph, authorization matrix, request composer, lint
docs/              Specification and decision records
notes/             Design reviews and plans (non-normative)
scripts/generate.mjs   Generates id patterns, the Shape dispatcher, the catalog and embedded schemas
```

## Use

Node 22 or later:

```bash
npm install
```

```bash
npm run build && npm test
```

```bash
npm run validate && npm run lint
```

```bash
node packages/cli/dist/cli.js matrix examples/simple-spa
```

Start the explorer:

```bash
npm run dev
```

Start with the [documentation index](docs/README.md).
