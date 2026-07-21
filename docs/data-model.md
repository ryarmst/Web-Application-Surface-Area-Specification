# Data model and data flow

The Application **Data Model** describes conceptual business data. It is not a dump of JSON request bodies.

## Why it exists

Security and quality analysis often needs questions like:

- Where can `User.username` be written?
- Which interactions read `Order.id` from a path parameter?
- Does a value returned by login flow into later Authorization headers?

Those questions require stable field identity across interactions.

## Entities and fields

```json
{
  "id": "acme:shop:data:User",
  "description": "Application user account",
  "name": "User",
  "fields": [
    {
      "id": "acme:shop:data:User.id",
      "description": "Stable user identifier",
      "name": "id",
      "dataType": "uuid",
      "identifier": true
    },
    {
      "id": "acme:shop:data:User.username",
      "description": "Login username",
      "name": "username",
      "dataType": "string",
      "sensitive": true
    }
  ]
}
```

## Value Sets

Define allow-lists once at application scope:

```json
{
  "id": "acme:shop:values:order-status",
  "description": "Allowed order status values",
  "name": "order-status",
  "values": [
    { "value": "pending" },
    { "value": "paid" },
    { "value": "shipped" }
  ]
}
```

Reference them from Fields and from REST parameters via `valueSetRef`.

## Bindings

Use a **Data Binding** wherever wire data corresponds to model data:

| Site | Purpose |
| --- | --- |
| REST parameter `data` | Path/query/header/cookie/body → field |
| Observation Input `data` | Variant-specific binding |
| Observation Output `data` | Returned value → field |
| Outcome `entityRef` / `fieldRefs` | Effect target |
| State `request.inputs[].data` | Ambient header/cookie value → field |

Roles: `read`, `write`, `read-write`, `identifier`, `filter`, `unknown`.

### Auth token flow

A login Observation's Output binds to a field (e.g. `Session.token` with `role: write`); a State's `request.inputs[]` Authorization header binds that same field via `data.fieldRef`. Joining on `fieldRef` shows the login-issued value flowing into later authenticated requests, and tells an executor which produced value to inject. Multi-step propagation is orchestrated by [Workflows](workflows.md) (a login Workflow produces the field and the authenticated State); the bindings here express the single-step correspondence.

## Path parameters

For `/users/{userId}`, bind the path parameter:

```json
{
  "name": "userId",
  "in": "path",
  "required": true,
  "data": {
    "fieldRef": "acme:shop:data:User.id",
    "role": "identifier"
  }
}
```

## Tracing write vs read

Convention for tooling (not enforced by schema yet):

1. Observation Outcome `effect: create|update` + Output/Input bindings with `role: write` → writers
2. Parameters/Inputs/Outputs with `role: read` or `identifier` used in later interactions → readers
3. Join on `fieldRef` / `entityRef`

Future relationship objects can make these edges explicit. In 0.1, consistent `fieldRef` usage is enough to enable tracing.
