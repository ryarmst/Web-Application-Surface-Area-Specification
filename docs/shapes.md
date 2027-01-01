# Shapes, Kinds & Encodings

A **Shape** describes the structure, meaning, and sensitivity of a single value—anything from a UUID path parameter to an entire JSON response body or an XML SOAP element.

---

## Inline vs. Standalone Shapes (Decision Guide)

In WASMS 0.6, **Shapes are inline by default** ([ADR 0013](decisions/0013-shapes.md)). Promoting only the values that matter keeps large models readable and prevents hundreds of throwaway Shape files from cluttering your workspace.

| Situation | Use | Why |
| --- | --- | --- |
| One-off query param (`page`, `sort`, `limit`) or single-use body | **Inline `shape`** | Keeps the Interaction self-contained; still validated by the Kind dispatcher. |
| Value shared across endpoints (`orderId`, `userId`, `accessToken`) | **Standalone `shp_` (`shapeRef`)** | Acts as the join key for data-flow and IDOR analysis. |
| Field on a business Entity (`User`, `Order`) | **Standalone `shp_` (`shapeRef`)** | Entities reference standalone Shapes. |
| Value with `tracking: "secret"` or `"essential"` | **Standalone `shp_` (`shapeRef`)** | Gives stores and redactors a stable ID to key on. |

### Inline Shape Example
```json
{
  "name": "displayName",
  "in": "body",
  "bodyPath": "/displayName",
  "shape": {
    "kind": "string",
    "maxLength": 80,
    "semantic": "display-name"
  }
}
```

### Standalone Shape Document (`shapes/shp_….json`)
```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/shape.json",
  "id": "shp_01M8QEDC0N000000000000000N",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Order id",
  "kind": "uuid",
  "version": 4,
  "semantic": "identifier",
  "tracking": "essential",
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1
  }
}
```

Wherever a Shape is expected, provide **exactly one** of `shapeRef` or `shape`. Unused standalone Shapes are flagged by the linter (`WASMS-L105`).

---

## Common Shape Properties

| Property | Meaning |
| --- | --- |
| `kind` | *(Required)* Short Kind name (table below), e.g. `uuid`, `jwt`, `json-object`. |
| `semantic` | What the value means (`identifier`, `credential`, `csrf-token`, `email`, `money`…; [`registry/semantics.json`](../registry/semantics.json)). |
| `tracking` | Controls storage and redaction: `ignore` *(default)*, `essential` (worth recording observed values), or `secret` (never record as a literal or export unredacted; enforced by `WASMS-L011`). |
| `encodings` | Wire transforms wrapping this value, outermost first (below). |
| `examples` | Sample illustrative values (never set on `tracking: "secret"` Shapes). |
| `hints` | Scanner insertion hints (`reflected`, `injectable`, `doNotFuzz`, `sinks`). |
| `group`, `tags` | Navigation metadata (standalone Shapes). |

---

## Shape Kinds

Each `kind` selects a dedicated schema under `schemas/kinds/<kind>.json` via the generated dispatcher `schemas/kinds/shape.json`, so any JSON Schema Draft 2020-12 validator validates both standalone and inline Shapes automatically.

### Scalar & Specialized Kinds

| `kind` | Kind-specific properties |
| --- | --- |
| `string` | `pattern`, `minLength`, `maxLength`, `format` |
| `integer`, `number` | `minimum`, `maximum` |
| `boolean`, `null` | *(none)* |
| `uuid` | `version` |
| `datetime` | `precision` (`date`, `seconds`, `milliseconds`) |
| `enum` | `values`: `[{ value, description? }]` |
| `jwt` | `algorithms`, `claims`: `[{ name, shapeRef or shape }]` |
| `binary` | `contentType`, `maxBytes` |
| `opaque` | *(none)* — placeholder for an unanalyzed value (`WASMS-L107` reminds you to refine it) |

### Container Kinds

| `kind` | Kind-specific properties |
| --- | --- |
| `json-object` | `properties` (child entries), `additionalMembers` |
| `json-array` | `items` (`shapeRef` or `shape`), `minItems`, `maxItems` |
| `urlencoded-form` | `fields` (child entries), `keyStyle` (`flat`, `bracket`, `bracket-indexed`, `bracket-empty`, `dot`, `slash`, `colon`) |
| `multipart-form` | `parts` (child entries), `partContentTypes` |
| `delimited-list` | `separator`, `pairSeparator`, `items` |
| `xml-element` | `elementName`, `namespace`, `attributes`, `children`, `textContent` |

Container children each specify `key`, one of `shapeRef` or `shape`, and optional `presence`, `repeatable`, and `description`:

```json
{
  "kind": "json-object",
  "properties": [
    {
      "key": "id",
      "shapeRef": "shp_01M8QEDC0N000000000000000N"
    },
    {
      "key": "total",
      "shape": {
        "kind": "number",
        "semantic": "money"
      }
    }
  ]
}
```

A format that this list lacks, such as Protobuf or CBOR, takes a Kind named `x-…`: `{ "kind": "x-protobuf", "messageType": "shop.Order" }`. Such a Shape has the common properties and any members of its own. Tools keep it, and cannot check a value against it or build one (`WASMS-L212`, [ADR 0037](decisions/0037-open-lists.md)). Use `opaque` when nothing is known about the value.

> **Adding a new Kind:** Add `schemas/kinds/<new-kind>.json` and run `npm run generate` to update the dispatcher and embedded bundles.

---

## Encodings (Wire Transforms)

`encodings` lists wire transforms **from the outside (wire) inward**, using names from [`registry/encodings.json`](../registry/encodings.json): `base64`, `base64url`, `url-encode`, `hex`, `gzip`, `deflate`, `json-string`, `html-entities`.

For example, Base64 wrapping a URL-encoded string:

```json
"encodings": ["base64", "url-encode"]
```

When an encoding needs parameters, use the object form:

```json
"encodings": [
  {
    "encoding": "base64",
    "settings": { "padding": false }
  }
]
```

---

**Next:** [Data Model & Data Flow](data-model.md) — grouping Shapes into Entities and tracing values across endpoints.
