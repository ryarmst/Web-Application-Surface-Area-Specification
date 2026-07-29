# Data model and data flow

Shapes provide stable value identity across Interactions. The optional Data Model adds business meaning.

## Entities

An Entity groups Shapes without redefining them:

```json
{
  "id": "acme:shop:data:User",
  "name": "User",
  "description": "Application user account.",
  "fields": [
    {
      "name": "id",
      "shapeRef": "acme:shop:shape:user-id"
    },
    {
      "name": "username",
      "shapeRef": "acme:shop:shape:username"
    }
  ]
}
```

Entities are optional. A Shape can exist without an Entity.

## Enum values

An enum is a Shape whose Kind is `enum`:

```json
{
  "id": "acme:shop:shape:order-status",
  "description": "Status of an order.",
  "kind": "https://wasms.dev/schemas/kinds/enum.json",
  "values": [
    { "value": "pending" },
    { "value": "paid" },
    { "value": "shipped" }
  ]
}
```

Parameters and Entity properties reference the same Shape.

## Data flow

Use `shapeRef` wherever the same value appears:

- REST parameter
- Input or Output
- Variable
- Entity property
- Principal ownership record
- Workflow input

Use `entityRef` only when one Shape belongs to several Entities and the intended Entity is unclear.

For example, a login Output and an authenticated State Input can both reference the session-token Shape. A tool can then trace the produced token into later requests.

Outcomes record read and write effects with `effect`, optional `entityRef`, and optional `shapeRefs`.
