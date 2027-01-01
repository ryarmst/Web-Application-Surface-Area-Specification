# Data Model & Data Flow

**Shapes** describe wire values; **Entities** give those values business meaning (such as `User`, `Order`, or `Invoice`).

Entities are optional—you can map an entire API without them—but adding them unlocks two high-value capabilities: **ownership/IDOR modeling** (`Principal.owns`) and **business-level data-flow tracing**.

---

## Defining an Entity

An Entity groups named `fields` pointing to standalone Shapes and optional `relationships` to other Entities:

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/entity.json",
  "id": "ent_01M8QEDC0H000000000000000H",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Order",
  "description": "A customer purchase order.",
  "fields": [
    { "name": "id", "shapeRef": "shp_01M8QEDC0N000000000000000N" }
  ],
  "relationships": [
    {
      "name": "owner",
      "entityRef": "ent_01M8QEDC0G000000000000000G",
      "cardinality": "one"
    }
  ],
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1
  }
}
```

- `relationships[].cardinality` is `one`, `many`, `zero-or-one`, or `zero-or-many`.
- Entities do **not** define wire payloads—they stay decoupled from whether an endpoint speaks JSON, XML, or form-encoded data.

---

## Connecting Entities to the Surface

Three links tie your API surface back to business Entities:

1. **Parameters & Inputs (`entityRef`)** — marks which Entity an identifier refers to (for example, `orderId` → `Order`).
2. **Observation Outcomes (`outcomes[].entityRef`)** — records what an Interaction did to that Entity (`create`, `read`, `update`, `delete`, `search`).
   An Interaction's `operation` states the same as a purpose, without an Observation: `{ "action": "read", "entityRef": "ent_…", "scope": "instance" }` ([Protocols](protocols.md#operation)).
3. **Principal Ownership (`Principal.owns`)** — lists concrete Entity instances owned by each test user, which `roleRelative` inputs pull from when testing IDOR ([Roles & Principals](roles-and-principals.md)).

---

## How Data Flow Works

WASMS does not require you to draw manual arrows between every endpoint. Instead, **standalone Shapes are the join key**:

```text
POST /orders  ──output──▶  Order id (shp_…0N)  ──input──▶  GET /orders/{orderId}
```

Whenever the same standalone `shapeRef` appears in an Observation `output` (or `response.body`) and in another Interaction's parameter or Input, tools automatically know where that value originates and everywhere it can be replayed.

In `@wasms/core`, call `graph.shapeUsages(shapeId)` to retrieve every place a standalone Shape is referenced across the model.

---

**Next:** [Roles & Principals](roles-and-principals.md) — modeling authorization labels, test users, and ownership.
