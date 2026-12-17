# Validation

A graph is checked in two layers. JSON Schema checks each document's structure; the linter checks the graph as a whole and reports how complete it is.

```bash
wasms validate examples/simple-spa
```

```bash
wasms lint examples/simple-spa --level scan-ready
```

`wasms validate` exits with status 1 if any document or exchange fails its schema. `wasms lint` also runs schema validation and exits with status 1 only when it finds errors.

## Schemas

All schemas use JSON Schema Draft 2020-12 and live under `schemas/`, with `$id` URLs of the form `https://wasms.dev/schemas/0.6/<path>`. Relative `$ref`s resolve against `$id`, so register every schema by `$id` before validating. `schemas/wasms.json` lists them all and maps document types to their schemas.

A document must name the schema for its type in `$schema` (an `int_` id needs `core/interaction.json`). Interactions dispatch their `representation` on `protocol`; Shapes dispatch on `kind` through the generated `schemas/kinds/shape.json`.

Schemas check structure only. A document needs its id, `$schema`, parent reference, `name`, `provenance` and its discriminator (`protocol`, `kind`, `type`); `description` and Observations are optional. Imports and drafts therefore always validate, and completeness is the linter's job ([ADR 0012](decisions/0012-schema-validity-and-lint-tiers.md)).

### Generated files

`scripts/generate.mjs` builds the id patterns (`schemas/meta/ids.json`), the Shape dispatcher, the catalog and the schema and registry modules embedded in `@wasms/core`. Run it after changing a schema, a Kind or a registry:

```bash
npm run generate
```

CI runs `npm run generate:check` and fails if a generated file is stale.

## Lint

The linter reports findings at three levels:

| Level | Meaning |
| --- | --- |
| `error` | The graph is broken: unresolved references, duplicate ids or signatures, path tokens without parameters, invalid expressions, secrets recorded as literals. |
| `mapped` | Usable but incomplete for people: missing descriptions, unregistered vocabulary, unverified inferences. |
| `scan-ready` | What automated testing still needs: Observations, denied signatures, a way to authenticate each State, safety levels, untested States. |

Every rule has an id (`WASMS-L001`…) and is described in [lint-rules.md](lint-rules.md). `wasms rules` prints the list.

## Authorization matrix

```bash
wasms matrix examples/simple-spa
```

prints Interactions against States, with the observed dispositions in each cell, `UNTESTED` for applicable States with no Observation and `-` for States that do not apply. The explorer shows the same matrix.

## In code

```ts
import { Graph, lintGraph, validateDocument } from "@wasms/core";
import { loadFolder } from "@wasms/core/node";

const { graph } = await loadFolder("examples/simple-spa");
const errors = lintGraph(graph, { level: "error" });
```

`validateDocument(doc)` returns `{valid, errors}` with a JSON Pointer path and message per error.
