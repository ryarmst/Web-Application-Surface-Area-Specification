# Identifiers, references and files

## Identifiers

Every document id is a type prefix, an underscore and a [ULID](https://github.com/ulid/spec):

```text
int_01M8QEDC0W000000000000000W
```

The prefix names the object type (table in [ontology.md](ontology.md); source of truth `registry/object-types.json`). The ULID is 26 Crockford base32 characters (no `I`, `L`, `O` or `U`), and its first 10 characters encode the creation time in milliseconds, so ids sort by creation.

Ids never change. Renaming an object changes its `name` (and optional `slug`), not its id. Mint ids with the CLI:

```bash
wasms new-id interaction 3
```

Observation ids (`obs_`) are unique across the graph even though Observations are nested in their Interaction.

## References

References are properties ending in `Ref` or `Refs` whose values are ids. Each reference property only accepts ids of its target type: `interfaceRef` must start with `ifc_`, so a reference to the wrong type fails schema validation. Slugs and names are never accepted as references.

References point from child to parent only ([ADR 0005](decisions/0005-references.md)):

- an Interaction names its Interface (`interfaceRef`);
- an Interface names its Application and Target Scope;
- every other document names its Application (`applicationRef`).

Nothing lists its children. Tools derive collections (an Interface's Interactions, the users of a Shape) by indexing the graph. The one list that is not containment is `Interface.applicableStateRefs`, which says which States belong in that Interface's authorization matrix.

The linter reports references that do not resolve (`WASMS-L002`).

## Schema URLs

Every document has a `$schema` property with the versioned URL of its schema:

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/interaction.json",
  "id": "int_01M8QEDC0W000000000000000W",
  "interfaceRef": "ifc_01M8QEDC040000000000000004",
  "name": "Get order",
  "protocol": "rest",
  "representation": { "method": "GET", "path": "/orders/{orderId}" },
  "provenance": { "origin": "manual", "verified": true, "confidence": 1 }
}
```

The validator rejects a document whose `$schema` does not match its id prefix. The catalog `schemas/wasms.json` maps document types to schema URLs and records the spec version.

## Common properties

Every top-level document has:

| Property | Required | Meaning |
| --- | --- | --- |
| `$schema` | yes | Versioned schema URL. |
| `id` | yes | Type-prefixed ULID. |
| `name` | yes | Display name. |
| `provenance` | yes | Where the fact came from (below). |
| `slug` | no | Short readable handle for tools and URLs. Not a reference. |
| `description` | no | The linter reports it missing at the `mapped` level. |
| `tags` | no | Free-form labels. |
| `extensions` | no | Tool-specific data under `x-` keys. |

### Provenance

```json
"provenance": {
  "origin": "observed",
  "verified": true,
  "confidence": 0.95,
  "source": "burp-import",
  "evidence": ["sha256:094a2d41…"],
  "notes": "Replayed on 2026-12-01."
}
```

- `origin`: `observed` (seen in traffic), `documented` (from a specification or documentation), `inferred` (deduced, for example by a language model) or `manual` (entered by a tester).
- `verified`: whether the fact has been confirmed by replaying its evidence or by an independent source. Inferences by a language model never verify themselves.
- `confidence`: 0 to 1.
- `source`, `sourceRef`: the tool, run or document it came from.
- `evidence`: exchange hashes ([evidence.md](evidence.md)).

Nested objects inherit their document's provenance; Observations may carry their own. Who changed what, and when, is audit data kept by the store, not part of the document ([ADR 0011](decisions/0011-provenance-and-verification.md)).

## Files

The JSON interchange format is a folder with one file per document, in a folder per type, named by id:

```text
application.json
target-scopes/tgt_….json
interfaces/ifc_….json
interactions/int_….json
shapes/shp_….json
entities/ent_….json
states/st_….json
contexts/ctx_….json
roles/rol_….json
principals/prn_….json
auth-schemes/auth_….json
workflows/wf_….json
controls/ctl_….json
findings/fnd_….json
evidence/<sha256 hex>.json
index.md
```

`index.md` is generated (`wasms index <dir>`) and maps ids to names for people browsing the files. Renaming an object never moves its file. Change history is never exported ([ADR 0002](decisions/0002-storage-and-interchange.md)).
