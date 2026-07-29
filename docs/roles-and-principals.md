# Roles and Principals

A Role is an authorization label. A Principal is a concrete identity used for testing.

## Roles

Roles are flat. WASMS does not infer that one Role includes another.

```json
{
  "id": "acme:shop:role:admin",
  "name": "admin",
  "description": "Back-office administrator.",
  "entitlements": ["manage-orders", "manage-users"]
}
```

Observation States provide the Role rows of an authorization matrix.

## Principals

```json
{
  "id": "acme:shop:principal:customer-a",
  "name": "customer-a",
  "description": "Primary customer test account.",
  "roleRefs": ["acme:shop:role:customer"],
  "credential": {
    "type": "password",
    "secretRef": "secret:acme/shop/customer-a"
  },
  "owns": [
    {
      "entityRef": "acme:shop:data:Order",
      "shapeRef": "acme:shop:shape:order-id",
      "value": "O-1001"
    }
  ]
}
```

Prefer `secretRef` to an inline credential value.

`owns` identifies an Entity instance through the Shape of its identifier. This supports ownership and IDOR tests.

## IDOR setup

Use two Principals with the same Role:

- one Principal owns a resource
- the other does not

A `role-relative` Variable with `ownership: "other"` selects an identifier owned by the other Principal:

```json
{
  "name": "victimOrderId",
  "description": "Order id owned by another customer.",
  "provider": "role-relative",
  "ownership": "other",
  "shapeRef": "acme:shop:shape:order-id"
}
```

The Observation disposition records whether access was allowed or denied.
