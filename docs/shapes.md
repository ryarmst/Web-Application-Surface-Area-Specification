# Shapes, Kinds, and Encodings

A Shape describes one value. It can describe a scalar, such as an id, or a container, such as a JSON object.

## Shape

Every Shape has:

- `description`
- `kind`, containing the `$id` URL of its Kind schema

A standalone Shape also has an `id`. An inline Shape does not.

```json
{
  "id": "acme:shop:shape:order-id",
  "description": "Stable order identifier.",
  "kind": "https://wasms.dev/schemas/kinds/uuid.json",
  "semantic": "identifier",
  "tracking": "essential"
}
```

`semantic` is an open label for what the value means. Examples include `identifier`, `credential`, `filter`, and `quantity`.

`tracking` controls observed-value storage:

- `essential`: record observed values
- `secret`: never record values
- `ignore`: do not record values; this is the default

## Kind

A Kind is a JSON Schema file in `schemas/kinds/`. A validator reads a Shape's `kind` URL and validates the Shape against that schema.

There is no central Kind dispatcher. Adding a Kind means adding one schema file.

Container Kinds use `shapeRef` for shared child Shapes and `shape` for inline children:

```json
{
  "id": "acme:shop:shape:order",
  "description": "Order response object.",
  "kind": "https://wasms.dev/schemas/kinds/json-object.json",
  "properties": [
    {
      "key": "id",
      "shapeRef": "acme:shop:shape:order-id",
      "presence": "required"
    }
  ]
}
```

Exactly one of `shapeRef` and `shape` is allowed.

## Encoding

An Encoding describes a named wire transform. Shared Encoding documents live in `registry/encodings/`.

A Shape lists encodings from the wire inward. Base64 wrapping URL-encoded text is:

```json
"encodings": [
  "wasms:encoding:base64",
  "wasms:encoding:url-encode"
]
```

Use the object form only when an Encoding needs settings:

```json
{
  "encodingRef": "wasms:encoding:example",
  "settings": {
    "mode": "strict"
  }
}
```
