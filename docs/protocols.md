# Representations and `formType`

`formType` names the protocol grammar of an Interface and Interaction. It does not point to a separate Form document.

The Interface may hold protocol defaults in `formConfig`. Each Interaction owns its concrete wire `representation`.

## REST

A REST representation contains a method, path, parameters, and optional content types:

```json
{
  "method": "GET",
  "path": "/users/{userId}",
  "parameters": [
    {
      "name": "userId",
      "in": "path",
      "presence": "required",
      "shapeRef": "acme:shop:shape:user-id",
      "semantic": "identifier"
    }
  ],
  "responseContentType": "application/json"
}
```

Rules:

- Every `{token}` has a matching path parameter.
- Every path parameter uses `presence: "required"`.
- Every parameter has exactly one of `shapeRef` or inline `shape`.
- `repeatable` is a separate boolean. It is not a presence value.
- Only `presence` and `semantic` override Shape information.

## Body values

Use `in: "body"` for request body values.

`bodyPath` identifies a member inside a structured body:

- JSON: a JSON Pointer such as `/items/0/sku`
- URL-encoded form: a key such as `email`
- multipart form: a part name

Omit `bodyPath` when the parameter represents the whole body.

Shapes describe structure and serialization:

- `json-object` and `json-array` describe JSON containers.
- `urlencoded-form` describes form fields and key style.
- `multipart-form` describes parts and per-part content types.
- `delimited-list` describes comma-, pipe-, space-, or other separated values.
- `binary` describes files and raw bytes.

## Inputs and Variables

An Observation Input links to a parameter by name:

```json
{
  "name": "userId",
  "description": "Target user.",
  "parameter": "userId",
  "value": "${victimUserId}"
}
```

The Input inherits the parameter's Shape. If it also has `shapeRef`, the references must match.

`${name}` is a runtime Variable. `{name}` in a REST path is a path slot. They are different syntaxes.

## Other protocols

GraphQL and WebSocket representation schemas are currently small stubs. Add a new protocol by:

1. adding a representation schema under `schemas/forms/`
2. adding the `formType` branch to `interaction.json`
3. documenting how its wire locations map to Shapes

No central Form object is needed.
