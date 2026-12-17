# Migrating from 0.5

`wasms migrate` converts a 0.5 graph folder into a 0.6 export folder:

```bash
wasms migrate path/to/0.5-graph path/to/0.6-output
```

It mints new ids, rewrites references, writes the 0.6 file layout and `index.md`, prints notes about anything it could not carry over, and lints the result at the `error` level. The output is a starting point: review the notes, then run `wasms lint` at the `mapped` and `scan-ready` levels.

## What changes

| 0.5 | 0.6 |
| --- | --- |
| Hierarchical ids (`acme:store:iface:rest-api:login`) | Type-prefixed ULIDs. The migration is deterministic within one run but produces new ids each time it runs at a different time. |
| Application lists everything (`interfaceRefs`, `shapeRefs`…) | Children point to the Application; the lists are dropped. |
| Data Model document | Removed; Entities point to the Application. |
| Technology documents | `Application.technologies` entries. |
| `formType`, `formConfig` | `protocol`, `protocolConfig`. |
| Interface `stateRefs` | `applicableStateRefs`. |
| Kind URLs (`…/kinds/uuid.json`), `iso-datetime`, `null-value` | Short names: `uuid`, `datetime`, `null`. |
| Encoding ids (`wasms:encoding:base64`) | Registry names (`base64`); `json-string-escape` becomes `json-string`. |
| Input `value` with `${name}` | `variable: "name"`, or an `expression` with `{$vars.name}` when mixed with text. |
| Input `from` | `expression`. |
| `$principal.credential.secretRef` | `$secrets.<handle>`. In 0.5 this expression produced the secret's handle, not its value. |
| Variable `provider` | A value source: `role-relative` → `roleRelative`, `fuzz` → `fuzz`, `generated` → `generated`, `workflow` and others → `external` (bind them from a Workflow step instead). |
| Observation `when` | Dropped. Ownership is expressed with `roleRelative` inputs, other conditions with Contexts. |
| Observation `examples` | Dropped; re-link evidence by hash. |
| Workflow binding `from` / `value` | `expression` / `literal`. |
| Principal credential `secretRef: "secret:…"` | Handle without the `secret:` prefix. Any inline credential value is dropped. |
| Findings referenced from objects (`findingRefs`) | Finding `targetRefs`; migrated Findings get `kind: behavior`. |

Every migrated document gets provenance `{origin: "manual", verified: false, confidence: 0.5, source: "wasms-migrate-0.5"}` with the 0.5 id in `notes`.

## After migrating

Expect these follow-up tasks:

- Add response signatures to denied Observations (`WASMS-L202`). 0.5 had no way to record them.
- Replace static credential headers with a login Workflow and `establishedBy` (`WASMS-L203`).
- Set `safety` on state-changing Interactions (`WASMS-L204`).
- Fix literals recorded for secret Shapes (`WASMS-L011`). The 0.5 Acme Store example recorded a literal login email for a Shape marked secret; the migration reports it rather than guessing.

The 0.5 Acme Store example is kept as a test fixture in `packages/core/fixtures/simple-spa-0.5`, and the test suite migrates it on every run.
