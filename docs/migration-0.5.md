# Migrating from 0.5 to 0.6

WASMS 0.6 is a clean break from 0.5. Use `wasms migrate` to convert an existing 0.5 graph directory into a 0.6 export folder:

```bash
npx wasms migrate path/to/0.5-graph path/to/0.6-output
```

The command mints type-prefixed ULIDs, rewrites all references, writes the 0.6 folder layout plus `index.md`, prints migration notes for anything that could not be translated automatically, and runs `wasms lint --level error`.

Treat the output as a **starting point**: review the printed notes, then run `npx wasms lint path/to/0.6-output --level scan-ready` to see what new 0.6 capabilities (response signatures, `safety` levels, login Workflows) you should fill in next.

---

## Summary of 0.5 → 0.6 Changes

| Area | 0.5 | 0.6 |
| --- | --- | --- |
| **Identifiers** | Hierarchical slugs (`acme:store:iface:rest-api:login`) | Type-prefixed ULIDs (`int_01M8…`). Deterministic within one migration run. |
| **Containment** | Application listed all children (`interfaceRefs`, `shapeRefs`, …) | Child → parent only (`applicationRef`, `interfaceRef`); parent lists removed. |
| **Data Model** | Separate `DataModel` document | Removed; `Entity` documents point directly to `applicationRef`. |
| **Technologies** | `Technology` documents with a name and version | [Technology](technologies.md) documents with a `product`, `indicators` and `appliesTo`. |
| **Protocols** | `formType`, `formConfig`, `schemas/forms/` | `protocol`, `protocolConfig`, `schemas/protocols/`. |
| **Interface States** | `Interface.stateRefs` | `Interface.applicableStateRefs` (authz-matrix columns only). |
| **Shapes & Encodings** | Kind URLs (`…/kinds/uuid.json`), `iso-datetime`, `null-value`; `wasms:encoding:base64`, `json-string-escape` | Short names (`uuid`, `datetime`, `null`; `base64`, `json-string`). |
| **Inputs & Expressions** | `value` with `${name}`, `from`, `$principal.credential.secretRef` | `variable: "name"` or `expression` (`{$vars.name}`); `$secrets.<handle>` for secret values; `literal` never interpolated. |
| **Variables** | `provider: role-relative \| fuzz \| generated \| workflow` | Value source (`roleRelative`, `fuzz`, `generated`, or `external` + Workflow step `bindings`). |
| **Observations** | `when` object and `examples` array | Dropped. Ownership moves to `roleRelative` inputs, conditions to `Context`s, and traffic proof to `evidence` hashes. |
| **Workflow Bindings** | `from` / `value` | `expression` / `literal` / `computed`. |
| **Credentials** | `secretRef: "secret:…"` (and optional inline `value`) | `secretRef` without the `secret:` prefix; inline secret values are dropped. |
| **Findings** | Referenced from parents via `findingRefs` | `Finding.targetRefs` points to affected objects; migrated Findings default to `kind: "behavior"`. |

Every migrated document receives `{ origin: "manual", verified: false, confidence: 0.5, source: "wasms-migrate-0.5" }` with its original 0.5 ID preserved in `provenance.notes`.

---

## Recommended Post-Migration Checklist

After running `wasms migrate`, check these four items:

1. **Fix any secret literals (`WASMS-L011`):** If your 0.5 model stored a literal value for a `tracking: "secret"` Shape, replace it with `$secrets.<handle>` or `external`.
2. **Add denied response signatures (`WASMS-L202`):** Add `Interface.defaultSignatures.denied` or per-Observation `response.signature` criteria so scanners can verify authorization failures.
3. **Connect login Workflows (`WASMS-L203`):** Wire authenticated States to a login Workflow via `establishedBy` and replace static token placeholders with `$session.<output>`.
4. **Tag `safety` levels (`WASMS-L204`):** Mark non-GET Interactions as `safe`, `state-changing`, `destructive`, or `external-side-effect`.

> The original 0.5 Acme Store graph lives in `packages/core/fixtures/simple-spa-0.5` and is migrated automatically on every `npm test` run.
