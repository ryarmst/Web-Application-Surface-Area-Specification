# Identifiers, References & Files

Every WASMS model is a set of small JSON documents linked by stable IDs. This page explains how documents are identified, how they point to one another, what metadata every document shares, and how a model is laid out on disk.

---

## Identifiers (Type-Prefixed ULIDs)

Every object ID combines a short **type prefix**, an underscore, and a 26-character [ULID](https://github.com/ulid/spec):

```text
int_01M8QEDC0W000000000000000W
^^^ ^^^^^^^^^^ ^^^^^^^^^^^^^^^^
│   │          └─ 80 random bits (Crockford base32: no I, L, O, U)
│   └──────────── 48-bit timestamp in ms (IDs sort chronologically)
└──────────────── object type prefix (defined in registry/object-types.json)
```

**Why this matters:**
- **IDs never change.** Renaming an endpoint updates its `name` (and optional `slug`), never its `id` or filename—so references never break.
- **Wrong-type references fail immediately.** Because `interfaceRef` requires `^ifc_…` in JSON Schema, accidentally putting a State ID into `interfaceRef` is caught at schema validation time.
- **Mint IDs with the CLI:**
  ```bash
  npx wasms new-id interaction 3
  ```

Observation IDs (`obs_…`) are globally unique across the graph even though Observations are stored nested inside their Interaction.

---

## References (Child → Parent Only)

Reference properties end in `Ref` or `Refs` and **always hold an ID**—never a display name or slug.

Containment is stored in **one direction only** ([ADR 0005](decisions/0005-references.md)):
- An **Interaction** points to its Interface (`interfaceRef`).
- An **Interface** points to its Application (`applicationRef`) and Target Scope (`targetScopeRef`).
- Every other top-level document points to its Application (`applicationRef`).

Parents **never** maintain arrays of their children (`interfaceRefs`, `interactionRefs`, etc. were removed in 0.6). Instead, tools build indexes on load—so adding, moving, or deleting an object only touches one file and can never drift out of sync.

> **Note:** `Interface.applicableStateRefs` is *not* containment—it simply tells the authorization matrix which States are expected columns for that Interface.

Any ID-shaped reference that does not exist in the graph is reported as an error by the linter (`WASMS-L002`).

---

## Versioned `$schema` URLs

Every top-level document declares the versioned schema it conforms to:

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/interaction.json",
  "id": "int_01M8QEDC0W000000000000000W",
  "interfaceRef": "ifc_01M8QEDC040000000000000004",
  "name": "Get order",
  "protocol": "rest",
  "representation": {
    "method": "GET",
    "path": "/orders/{orderId}"
  },
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1
  }
}
```

The validator rejects any document whose `$schema` URL does not match its ID prefix (for example, an `int_` document claiming `core/state.json`). The generated catalog [`schemas/wasms.json`](../schemas/wasms.json) lists every schema in the release.

---

## Common Document Envelope

Every top-level document shares these properties:

| Property | Required | Purpose |
| --- | --- | --- |
| `$schema` | Yes | Versioned schema URL matching the document type. |
| `id` | Yes | Permanent type-prefixed ULID. |
| `name` | Yes | Human-readable display name. |
| `provenance` | Yes | Epistemic status: where the fact came from and how sure we are (below). |
| `slug` | No | Short URL-safe handle for tools and UI routes (never used as a reference). |
| `description` | No | Human explanation. Optional in schema so drafts save cleanly; flagged by the linter at `mapped` level (`WASMS-L101`). |
| `tags` | No | Free-form labels for filtering. |
| `extensions` | No | Tool-specific data under `x-` prefixed keys. |

Interactions, Workflows, and standalone Shapes also support `group` for feature areas like `"Orders"`.

### Provenance (How Much Should We Trust This?)

Because WASMS models combine human testing, proxy captures, OpenAPI imports, and LLM suggestions, every top-level document records its epistemic status:

```json
"provenance": {
  "origin": "observed",
  "verified": true,
  "confidence": 0.95,
  "source": "burp-import",
  "sourceRef": "engagement-2026-12",
  "evidence": ["sha256:094a2d41…"],
  "notes": "Confirmed by replay on 2026-12-01."
}
```

- **`origin`** *(required)*:
  - `observed` — Seen directly in captured traffic or live testing.
  - `documented` — Imported from docs or an API spec (such as OpenAPI or WSDL), not yet observed live.
  - `inferred` — Deduced by an analyzer or language model.
  - `manual` — Entered by a human tester without attached traffic evidence.
- **`verified`** *(required)* — `true` once replayed evidence matched the expected signature or an independent source corroborated it. LLM inferences never self-verify (`WASMS-L103` flags unverified inferences).
- **`confidence`** *(required)* — Number from `0` to `1`.
- **`source` / `sourceRef`** *(optional)* — Tool, person, import batch, or scan run that created it.
- **`evidence`** *(optional)* — Exchange hashes supporting the claim ([Evidence](evidence.md)).
- **`corroboratedBy`** *(optional)* — Other sources that recorded the same claim independently, each with `origin` and `source` and optionally `sourceRef` and `evidence`. The OpenAPI importer adds itself to an Interaction first seen in traffic, for example. Two independent sources verify a claim; two language-model inferences are not independent, and a language model cannot add to this list.
- **`review`** *(optional)* — Whether a person looked at the claim, which `verified` does not say. `state` is `question` (the `note` asks a person something), `rework` (the `note` says what a person wants changed) or `accepted`. Without it, nobody has reviewed the claim. Only a person sets `rework` and `accepted`, and `accepted` is cleared when an import, a scan or a language model changes what the claim says ([ADR 0031](decisions/0031-mapping-decisions.md)).

Nested objects inherit their parent document's provenance; Observations may override it with their own. `wasms verify` marks claims verified offline, from evidence and corroboration, and the store refuses writes that break the provenance write rules: a language-model write never leaves what it creates or changes verified ([ADR 0026](decisions/0026-offline-verification-and-write-rules.md)), and its changes to verified or hand-written claims wait for review ([ADR 0030](decisions/0030-review-rule.md)). **Audit history** (who edited which field and when) belongs to the database store, not the JSON documents ([ADR 0011](decisions/0011-provenance-and-verification.md)).

---

## Export Folder Layout

When exported to JSON (for git, code review, or sharing), a model lives in one directory with type-specific subfolders and ID-based filenames:

```text
my-app/
├── application.json
├── index.md                     # Generated id → name table for human browsing
├── target-scopes/tgt_….json
├── interfaces/ifc_….json
├── interactions/int_….json
├── shapes/shp_….json
├── entities/ent_….json
├── states/st_….json
├── contexts/ctx_….json
├── roles/rol_….json
├── principals/prn_….json
├── auth-schemes/auth_….json
├── workflows/wf_….json
├── controls/ctl_….json
├── technologies/tec_….json
├── findings/fnd_….json
├── engagements/eng_….json
└── evidence/<sha256-hex>.json   # Redacted HAR 1.2 exchanges
```

- Run `npx wasms index <dir>` to regenerate `index.md` whenever you add or rename objects.
- Because filenames are permanent IDs, renaming an object never causes file moves in git.
- Store revision history is never exported; exports represent current state losslessly ([ADR 0002](decisions/0002-storage-and-interchange.md)).

---

**Next:** [Protocols & Interactions](protocols.md) — modeling REST, GraphQL, SOAP, WebSocket, and browser surfaces.
