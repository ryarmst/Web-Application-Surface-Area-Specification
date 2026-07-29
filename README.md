# Web Application Surface Mapping Specification

WASMS is a JSON-based format for recording the observed surface of a web application. It models interfaces, interactions, states, data, workflows, and findings without claiming to be the application's intended API contract.

Current version: **0.5.0**.

## Main ideas

- An **Application** is the root of a multi-file graph.
- A **Target Scope** says where an application surface is reachable.
- An **Interface** names a protocol with `formType`, such as `rest`.
- An **Interaction** records one capability and its wire representation.
- An **Observation** records behavior for one State and set of Inputs.
- A **Shape** describes one value. Its **Kind** selects the JSON Schema used to validate it.
- An **Encoding** names a wire transform such as Base64.
- An optional **Entity** groups Shapes to give them business meaning.
- A **Workflow** composes Interactions into an executable sequence.

WASMS is descriptive. OpenAPI and similar formats are prescriptive contracts.

## Repository

```text
schemas/
  core/          Core graph objects
  workflows/     Workflow objects
  forms/         Wire representation schemas selected by formType
  kinds/         Shape Kind schemas
  encodings/     Encoding document schema
  meta/          Identifiers, references, and metadata
  primitives/    Shared scalar schemas
registry/
  encodings/     Shared Encoding documents
docs/            Human documentation
examples/        Example application graphs
packages/        Reusable tooling
apps/            WASMS Explorer
```

All schemas use JSON Schema Draft 2020-12. A Shape is validated against the Kind URL in its `kind` property.

## Example identifiers

```text
acme:shop
acme:shop:iface:rest-api
acme:shop:iface:rest-api:create-order
acme:shop:shape:order-id
acme:shop:state:customer
acme:shop:workflow:checkout
```

## Tooling

- `packages/rest-transformer` derives raw HTTP from REST Interactions.
- `apps/explorer` displays a graph and provides a request composer.
- `examples/simple-spa` is the bundled Acme Store example.

Install, test, and build:

```bash
npm install
npm test
npm run build
```

Start the Explorer:

```bash
npm run dev
```

Start with [the documentation index](docs/README.md) or [the overview](docs/overview.md).
