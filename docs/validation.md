# Validation

WASMS checks models in **two layers** so that rough drafts and raw imports can always be saved while broken references and scan-readiness gaps are caught clearly ([ADR 0012](decisions/0012-schema-validity-and-lint-tiers.md)):

1. **JSON Schemas** validate the **structure** of each individual file.
2. **The Linter** validates the **whole graph** (references, cross-document consistency, and mapping/scan completeness).

```bash
# Schema-check every document and evidence file
npx wasms validate examples/simple-spa

# Schema-check + graph lint at the desired readiness tier
npx wasms lint examples/simple-spa --level scan-ready
```

- `wasms validate` exits with status `1` if any document or evidence exchange fails its JSON Schema.
- `wasms lint` runs schema validation plus graph checks, and exits with status `1` **only on `error`-level findings** (`mapped` and `scan-ready` findings are informational and never block CI or saving drafts).

Separately from these two layers, `wasms analyze` runs heuristic [analysis rules](analysis-rules.md) that point at likely problems in the model or in the application, such as privilege inversions. Their results can be wrong, carry a confidence, and can be suppressed with a reason.

---

## Layer 1: Structural JSON Schemas

All schemas use **JSON Schema Draft 2020-12** under `schemas/`, with `$id` URLs of the form `https://wasms.dev/schemas/0.6/<path>`. Relative `$ref`s resolve against `$id`, so register every schema by `$id` (listed in `schemas/wasms.json`) before validating.

Key structural rules enforced by schema:
- **ID ↔ `$schema` match:** Every document must declare a `$schema` matching its ID prefix (an `int_` ID requires `core/interaction.json`).
- **Typed reference patterns:** Reference fields (`interfaceRef`, `stateRef`, `shapeRef`, …) enforce their target's ID prefix directly in schema.
- **Automatic dispatch:** `Interaction.representation` dispatches on `protocol`; both standalone and inline Shapes dispatch on `kind` via the generated `schemas/kinds/shape.json`.
- **Draft-friendly:** Required fields stay minimal (`$schema`, `id`, parent ref, `name`, `provenance`, and discriminator). `description` and `observations` are optional so incomplete drafts always validate.

### Regenerating Derived Schema Artifacts

`scripts/generate.mjs` generates the derived artifacts from `registry/object-types.json`, `registry/protocols.json` and `schemas/kinds/`:
- `schemas/meta/ids.json` (typed ID regex patterns)
- `schemas/protocols/protocol.json` (protocol names) and the protocol branches of `schemas/core/interaction.json`
- `schemas/kinds/shape.json` (Kind dispatcher)
- `schemas/wasms.json` (full catalog)
- `packages/core/src/generated/{schemas,registries,protocols}.ts` (browser + Node bundles, and the protocol registry as typed data)

After editing any schema, Kind, or registry file, regenerate and verify:

```bash
npm run generate
npm run generate:check
```

CI runs `npm run generate:check` on every push and fails if generated files are stale.

---

## Layer 2: Tiered Graph Linting

The linter groups rules into three readiness levels so teams can adopt WASMS incrementally:

| Level | Audience | Fails exit code? | Examples |
| --- | --- | --- | --- |
| `error` | Everyone (must fix) | **Yes (`1`)** | Schema errors, broken refs, duplicate IDs/signatures, mismatched path tokens, invalid expressions, secret literals. |
| `mapped` | Humans reviewing the model | No (`0`) | Missing descriptions, unregistered vocabulary terms, unverified LLM inferences, unused standalone Shapes, opaque Shapes. |
| `scan-ready` | Automated scanners | No (`0`) | Interactions with 0 Observations, denied Observations with no signature, States with no auth mechanism, missing `safety` levels, untested applicable States. |

See the complete rule catalog in [Lint Rules](lint-rules.md), or run `npx wasms rules`.

---

## Checking Authorization Coverage

```bash
npx wasms matrix examples/simple-spa
```

Prints an **Interaction × State** coverage table:
- Observed dispositions appear directly in each cell (e.g., `allowed`, `denied`, `allowed,denied`).
- **`UNTESTED`** marks an applicable State with no Observation on that Interaction.
- **`!`** after a cell marks Observations that contradict the Interaction's `intendedAccess` ([Roles & Principals](roles-and-principals.md#intended-access)).
- **`-`** marks a State excluded by the Interface's `applicableStateRefs`.

The browser Explorer renders the same matrix interactively.

---

## Programmatic Use (`@wasms/core`)

```ts
import { lintGraph, validateDocument } from "@wasms/core";
import { loadFolder } from "@wasms/core/node";

const { graph } = await loadFolder("examples/simple-spa");
const errors = lintGraph(graph, { level: "error" });

// Validate a single in-memory document
const result = validateDocument(doc); // { valid, schema, errors: [{ path, message, keyword }] }
```

---

**Next:** [Lint Rules Reference](lint-rules.md) — every rule ID (`WASMS-L001`–`WASMS-L207`) and how to fix it.
