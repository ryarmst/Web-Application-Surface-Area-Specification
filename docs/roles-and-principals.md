# Roles & Principals

WASMS separates *what permissions someone is supposed to have* (**Role**) from *which test account you actually log in with* (**Principal**). **States** then pair a Principal with a live session ([States, Sessions & Contexts](state.md)).

---

## Roles (Authorization Labels)

A **Role** is a flat authorization label such as `Customer`, `Librarian`, or `Admin`:

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/role.json",
  "id": "rol_01M8QEDC060000000000000006",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Customer",
  "entitlements": [
    "orders:read:own",
    "orders:create",
    "profile:update:own"
  ],
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1
  }
}
```

- **Roles are flat:** WASMS never assumes that `Admin` implicitly includes `Customer`. List every Role a Principal or State holds explicitly.
- **`entitlements`** are optional free-form strings documenting expected permissions.
- Interaction preconditions can require Roles via `preconditions.rolesAnyOf`.

---

## Principals (Concrete Test Accounts)

A **Principal** is a specific test identity (for example, *Alice* vs. *Bob*—both with the `Customer` role so you can test horizontal access control / IDOR):

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/principal.json",
  "id": "prn_01M8QEDC080000000000000008",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Alice (customer A)",
  "username": "alice@acme-store.test",
  "roleRefs": ["rol_01M8QEDC060000000000000006"],
  "credential": {
    "type": "password",
    "secretRef": "acme-store/customer-a"
  },
  "owns": [
    {
      "entityRef": "ent_01M8QEDC0H000000000000000H",
      "shapeRef": "shp_01M8QEDC0N000000000000000N",
      "literal": "3f2b8c1e-1d2a-4c5b-9e8f-0a1b2c3d4e5f"
    }
  ],
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1
  }
}
```

- **`credential.type`**: term from [`registry/credential-types.json`](../registry/credential-types.json) (`password`, `bearer-token`, `api-key`, `session-cookie`, `mtls-cert`, …).
- **`credential.secretRef`**: opaque handle in an external secret store—never a raw password. Read the secret value at run time with `$secrets.acme-store/customer-a`.
- **`owns`**: Entity instances owned by this test user, keyed by `entityRef`, optional `shapeRef`, and identifying `literal` (or runtime source).
- **`attributes`**: optional free-form notes (account tier, email, notes).

---

## How Ownership Powers IDOR Testing

When two Principals (Alice and Bob) both list their owned `Order` IDs in `owns`, a single `roleRelative` Input describes ownership checks without hardcoding brittle IDs into every Observation:

| Acting State | Input `roleRelative` | Resolved Order ID | Expected Disposition |
| --- | --- | --- | --- |
| Customer A (Alice) | `{ "ownership": "self", "entityRef": "ent_…0H" }` | Alice's order | `allowed` (`200`) |
| Customer A (Alice) | `{ "ownership": "other", "entityRef": "ent_…0H" }` | Bob's order | `denied` (`404`) |
| Admin | `{ "ownership": "any", "entityRef": "ent_…0H" }` | Any order | `allowed` (`200`) |

`@wasms/materialize` resolves `roleRelative` inputs directly from `Principal.owns` when it builds requests ([Materialization](materialization.md)).

---

**Next:** [States, Sessions & Contexts](state.md) — connecting Principals to live sessions and request headers.
