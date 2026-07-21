# Forms

A **Form** is the grammar of an Interface: how interactions are encoded on the wire.

An **Interaction representation** is the concrete encoding of one capability using that grammar.

This split keeps the core ontology protocol-agnostic.

## Form responsibilities

- Declare `formType`
- Describe supported input locations / routing conventions
- Capture protocol defaults (content types, upgrade path, …)

## Interaction representation responsibilities

- Identify the specific operation on the wire
- For REST: `method`, `path`, `parameters`
- Bind parameters to Data Model fields where possible
- Remain executable without baking in fixed parameter values

## REST

### Form (`rest-form`)

Useful fields:

- `parameterLocations` — path, query, header, cookie, body
- `defaultRequestContentType` / `defaultResponseContentType`
- `pathStyle` — resource | rpc-over-http | mixed | other
- `basePath` — documentation only. Scope matching uses the Target Scope `urlRegex`; concrete requests are built from Target Scope `baseUrl` + representation `path`.

### Representation (`rest-representation`)

```json
{
  "formType": "rest",
  "method": "GET",
  "path": "/users/{userId}",
  "parameters": [
    {
      "name": "userId",
      "in": "path",
      "required": true,
      "dataType": "uuid",
      "data": {
        "fieldRef": "acme:shop:data:User.id",
        "role": "identifier"
      }
    },
    {
      "name": "status",
      "in": "query",
      "required": false,
      "valueSetRef": "acme:shop:values:order-status",
      "data": {
        "fieldRef": "acme:shop:data:Order.status",
        "role": "filter"
      }
    }
  ]
}
```

Rules:

- Path templates use `{name}` tokens.
- Every `{name}` MUST have a parameter with `"in": "path"` and the same `name`.
- Prefer `data.fieldRef` / `valueSetRef` over literal values.
- Use Observation `inputs` for variant-specific constraints or examples.

### Body, form, and multipart parameters

A value carried in the request body uses `in: "body"`. To address an individual field within a structured body, set `bodyPath`:

- JSON body property → a JSON Pointer, e.g. `bodyPath: "/items/0/sku"`
- `application/x-www-form-urlencoded` field → the field name, e.g. `bodyPath: "email"`
- `multipart/form-data` part → the part name; file uploads use `dataType: "binary"` and the multipart `contentType`

Omit `bodyPath` when the parameter represents the whole body. `bodyPath` is only valid with `in: "body"`.

OpenAPI-inspired pieces intentionally reused: `in`, path templates, optional `style` / `explode`, optional `operationId`.

## Variables and placeholders

WASMS uses **two distinct brace syntaxes**; keep them separate:

| Syntax | Where | Meaning |
| --- | --- | --- |
| `{name}` | REST representation `path` | A structural **path-parameter slot**. Must have a matching `in: "path"` parameter. Resolved from an Input whose `parameter` equals `name`. |
| `${name}` | Any Input `value` string | A **runtime variable** substituted at execution time. Must reference a Variable declared on the same Observation. |

So a path `/users/{userId}` (structural slot) is filled by an Input with `parameter: "userId"` whose `value` may itself be a placeholder like `"${victimUserId}"` (runtime variable). This is Form-agnostic: the `${name}` convention applies equally to WebSocket message fields, GraphQL variables, and custom Forms.

Variables carry a `provider` (`fuzz`, `role-relative`, `workflow`, `generated`, `external`) that tells automation how to resolve the placeholder. See [authoring](authoring.md#placeholders-and-variables-fuzzing-idor) for IDOR and fuzzing examples.

## WebSocket (stub)

Web entry remains HTTP (upgrade). The Form may record `upgradePath`, `subprotocols`, and message content type. Message-level modeling will expand later.

## GraphQL (stub)

Records HTTP path and whether GET/POST were observed. Operation-level modeling will expand later.

GraphQL and REST Interfaces that expose “the same” capability still use **separate** Interactions.

## Adding a Form later

1. Add `schemas/forms/<type>/…`
2. Extend `schemas/forms/form.json` `oneOf`
3. Add a representation schema and include it in `interaction.representation.oneOf`
4. Document the Form in this file

No core ontology changes should be required.
