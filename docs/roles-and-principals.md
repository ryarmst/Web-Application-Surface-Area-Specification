# Roles and Principals

Authorization is such a common testing concern that WASMS models it with two first-class Application-level objects: **Role** (the class) and **Principal** (the concrete identity).

## Role

A Role is a named authorization role the Application recognizes — `anonymous`, `customer`, `admin`, `support`, and so on.

```json
{
  "id": "acme:shop:role:admin",
  "name": "admin",
  "description": "Back-office administrator.",
  "entitlements": ["manage-orders", "manage-users"]
}
```

Roles are **flat by design — there is no inheritance hierarchy.** Applications implement RBAC/ABAC in too many different ways for a modeled `admin ⊇ customer` relationship to be reliably correct; express effective-permission relationships in tooling or notes instead. `entitlements` are optional, unenforced capability labels for documentation and test targeting.

Roles are the **rows of the authorization matrix**: an Observation's State names one or more Roles via `roleRefs`, and reading disposition per Role per Interaction across the graph yields the matrix.

A State usually names a single Role. When it lists several `roleRefs`, they are read as a **conjunction** — an actor holding *all* of them — and the Observation's `disposition` applies to that role-set as a unit. For clean matrix rows, prefer the minimal Role(s) that actually gate the Interaction; model "an actor with roles X and Y" as multiple `roleRefs` only when both are genuinely required.

## Principal

A Principal is a concrete acting identity used in testing — usually a test user account, sometimes a service account or API client. It carries roles, optional credentials, and an ownership list.

```json
{
  "id": "acme:shop:principal:customer-a",
  "name": "customer-a",
  "username": "alice",
  "description": "Primary customer test account.",
  "roleRefs": ["acme:shop:role:customer"],
  "credential": {
    "type": "password",
    "secretRef": "secret:acme/shop/customer-a"
  },
  "owns": [
    { "entityRef": "acme:shop:data:Order", "fieldRef": "acme:shop:data:Order.id", "value": "O-1001" }
  ],
  "attributes": { "email": "alice@example.com" }
}
```

- `roleRefs` — the Roles this identity holds.
- `credential` — how it authenticates. Prefer `secretRef` (a handle to an external secret store) over an inline `value`; inline secrets are permitted but discouraged, and a dedicated secure-storage mechanism may come later.
- `owns` — which Entity instances this Principal owns. This is the ownership mechanism that makes IDOR testing precise.
- `attributes` — free-form extra properties (email, tenant, MFA enrollment, …).

## Ownership and IDOR

IDOR testing needs two identities of the **same Role** where one owns a resource and the other does not. Model both as Principals; record ownership on `owns`. Then an Observation acting as the non-owner uses a `role-relative` [Variable](forms.md#variables-and-placeholders) with `ownership: "other"` to mean "an id owned by a different Principal," and asserts the expected `disposition`.

```json
{
  "id": "acme:shop:iface:rest-api:get-order:obs:idor",
  "description": "customer-b reads customer-a's order.",
  "stateRef": "acme:shop:state:customer-b",
  "when": { "target": "other-owner" },
  "variables": [
    {
      "name": "victimOrderId",
      "provider": "role-relative",
      "ownership": "other",
      "fieldRef": "acme:shop:data:Order.id",
      "description": "An Order id owned by a different customer (e.g. customer-a's O-1001)."
    }
  ],
  "inputs": [
    { "name": "orderId", "description": "Target order.", "parameter": "orderId", "value": "${victimOrderId}",
      "data": { "fieldRef": "acme:shop:data:Order.id", "role": "identifier" } }
  ],
  "disposition": "denied"
}
```

If that observation's `disposition` were `allowed`, you have the finding.

## How States reference Roles and Principals

A [State](state.md) is the runtime condition a request runs under. It now names:

- `roleRefs` — the Role(s) active (abstract; the matrix axis).
- `principalRef` — an optional concrete Principal, when a specific identity matters (credentials to authenticate, ownership for IDOR).

Use role-only States for broad authorization coverage; add a `principalRef` for identity-specific cases. Workflows (e.g. authentication) use a Principal's `credential` to establish the State a Role needs.
