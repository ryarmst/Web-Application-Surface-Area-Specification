# Data model and data flow

Shapes give values identity; Entities give them business meaning. Both are optional, but IDOR and data-flow analysis need them.

## Entities

An Entity is a business object. Its fields point to standalone Shapes, and relationships point to other Entities:

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/entity.json",
  "id": "ent_01M8QEDC0H000000000000000H",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Order",
  "fields": [{ "name": "id", "shapeRef": "shp_01M8QEDC0N000000000000000N" }],
  "relationships": [{ "name": "owner", "entityRef": "ent_01M8QEDC0G000000000000000G", "cardinality": "one" }],
  "provenance": { "origin": "manual", "verified": true, "confidence": 1 }
}
```

`cardinality` is `one`, `many`, `zero-or-one` or `zero-or-many`.

## Linking the surface to Entities

- A parameter or Input with `entityRef` says the value identifies that Entity (`orderId` → Order).
- An Observation outcome with `entityRef` says what the request did to it (`create`, `read`, `delete`…).
- A Principal's `owns` lists the Entity instances that test identity owns, which `roleRelative` inputs draw from ([roles-and-principals.md](roles-and-principals.md)).

## Data flow

Data flows wherever the same standalone Shape appears in an output and in an input. In the Acme Store, `Create order` outputs `orderId` with the Order id Shape, and `Get order` takes a path parameter with the same Shape, so the model knows where order ids come from and where they can be replayed. `Graph.shapeUsages(shapeId)` in `@wasms/core` lists every place a Shape is used.
