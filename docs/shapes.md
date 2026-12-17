# Shapes, Kinds and Encodings

A Shape describes one value: a scalar such as an order id, or a container such as a JSON body. Shapes give values a stable identity across Interactions, which is what data-flow and IDOR analysis join on.

## Inline or standalone

Shapes are **inline by default**. A parameter that only appears once (`page`, `sort`, a single-use body) carries its Shape in place:

```json
{ "name": "displayName", "in": "body", "bodyPath": "/displayName", "shape": { "kind": "string", "maxLength": 80, "semantic": "display-name" } }
```

Make a **standalone** Shape document (`shp_…`) when the value is reused or matters across the graph: domain types, values that flow between endpoints (`userId`, `accessToken`), Entity fields, and anything with `tracking: essential` or `secret`. References use `shapeRef`:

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
  "provenance": { "origin": "manual", "verified": true, "confidence": 1 }
}
```

Wherever a Shape is expected, give exactly one of `shapeRef` and `shape`. The linter reports standalone Shapes nothing uses (`WASMS-L105`).

## Common properties

| Property | Meaning |
| --- | --- |
| `kind` | Required. One of the Kinds below. |
| `semantic` | What the value means: `identifier`, `credential`, `csrf-token`, `email`, `money`… (`registry/semantics.json`). |
| `tracking` | `essential`: record observed values. `secret`: never record or export values. `ignore` (default): do not record. |
| `encodings` | Wire transforms, outermost first. |
| `examples` | Sample values (never for secret Shapes). |
| `hints` | Insertion hints for scanners. |
| `group`, `reviewStatus`, `tags` | Navigation. |

## Kinds

`kind` is a short name. Each Kind's own properties are checked by `schemas/kinds/<kind>.json`.

| Kind | Properties |
| --- | --- |
| `string` | `pattern`, `minLength`, `maxLength`, `format` |
| `integer`, `number` | `minimum`, `maximum` |
| `boolean`, `null` | none |
| `uuid` | `version` |
| `datetime` | `precision`: `date`, `seconds`, `milliseconds` |
| `enum` | `values`: `[{value, description?}]` |
| `jwt` | `algorithms`, `claims`: `[{name, shapeRef or shape}]` |
| `binary` | `contentType`, `maxBytes` |
| `json-object` | `properties` (children), `additionalMembers` |
| `json-array` | `items` (one child Shape), `minItems`, `maxItems` |
| `urlencoded-form` | `fields` (children), `keyStyle`: `flat`, `bracket`, `bracket-indexed`, `bracket-empty`, `dot`, `slash`, `colon` |
| `multipart-form` | `parts` (children), `partContentTypes` |
| `delimited-list` | `separator`, `pairSeparator`, `items` |
| `xml-element` | `elementName`, `namespace`, `attributes`, `children`, `textContent` |
| `opaque` | none: not analysed yet (`WASMS-L107` reminds you) |

Container children are entries with a `key`, a `shapeRef` or `shape`, and optional `presence`, `repeatable` and `description`:

```json
{
  "kind": "json-object",
  "properties": [
    { "key": "id", "shapeRef": "shp_01M8QEDC0N000000000000000N" },
    { "key": "total", "shape": { "kind": "number", "semantic": "money" } }
  ]
}
```

`schemas/kinds/shape.json` is a generated dispatcher: it selects the Kind schema from `kind`, so any Draft 2020-12 validator can check inline and standalone Shapes. Run `npm run generate` after adding a Kind.

## Encodings

`encodings` lists transforms from the wire inward, using names from `registry/encodings.json` (`base64`, `base64url`, `url-encode`, `hex`, `gzip`, `deflate`, `json-string`, `html-entities`). Base64 wrapping URL-encoded text is:

```json
"encodings": ["base64", "url-encode"]
```

Use the object form when an encoding needs settings:

```json
"encodings": [{ "encoding": "base64", "settings": { "padding": false } }]
```
