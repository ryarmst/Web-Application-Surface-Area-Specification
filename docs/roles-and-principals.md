# Roles and Principals

A Role is an authorization label. A Principal is a concrete test identity. States combine them with a session ([state.md](state.md)).

## Roles

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/role.json",
  "id": "rol_01M8QEDC060000000000000006",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Customer",
  "entitlements": ["orders:read:own", "orders:create", "profile:update:own"],
  "provenance": { "origin": "manual", "verified": true, "confidence": 1 }
}
```

Roles are flat: WASMS does not infer that one Role includes another. `entitlements` are free-form strings describing what the Role should be able to do. Preconditions can require Roles with `rolesAnyOf`.

## Principals

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/principal.json",
  "id": "prn_01M8QEDC080000000000000008",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Alice (customer A)",
  "username": "alice@acme-store.test",
  "roleRefs": ["rol_01M8QEDC060000000000000006"],
  "credential": { "type": "password", "secretRef": "acme-store/customer-a" },
  "owns": [
    {
      "entityRef": "ent_01M8QEDC0H000000000000000H",
      "shapeRef": "shp_01M8QEDC0N000000000000000N",
      "literal": "3f2b8c1e-1d2a-4c5b-9e8f-0a1b2c3d4e5f"
    }
  ],
  "provenance": { "origin": "manual", "verified": true, "confidence": 1 }
}
```

- `credential.type` comes from `registry/credential-types.json`. `credential.secretRef` is a handle in an external secret store; the secret itself never appears in the graph. Read it with `$secrets.acme-store/customer-a`.
- `owns` lists Entity instances this Principal owns, with the identifying value. `roleRelative` inputs pick from these lists: `self` takes the acting Principal's value, `other` another Principal's, `any` anyone's. This is how one Observation describes an IDOR probe for every pair of users.
- `attributes` holds free-form notes.

## Testing ownership

To test that customers cannot read each other's orders, the Acme Store records `Get order` with:

- Customer A and `{"roleRelative": {"ownership": "self"}}`: allowed;
- Customer A and `{"roleRelative": {"ownership": "other"}}`: denied (404);
- Admin and `{"roleRelative": {"ownership": "any"}}`: allowed.

The REST transformer resolves these from `owns` when it builds requests.
