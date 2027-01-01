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

## Intended Access

An Observation records what a State got. An Interaction can also say what each Role should get, in `intendedAccess` ([ADR 0034](decisions/0034-intended-access.md)). A flaw in access control is a difference between the two.

```json
"intendedAccess": [
  { "who": { "roleRef": "rol_01M8QEDC060000000000000006" }, "access": "allowed", "objects": "own", "basis": "stated", "note": "The API documentation says a customer reads their own orders." },
  { "who": { "roleRef": "rol_01M8QEDC070000000000000007" }, "access": "allowed", "objects": "any", "basis": "stated" },
  { "who": { "anyone": true }, "access": "denied", "basis": "assumed" }
]
```

| Member | Meaning |
| --- | --- |
| `who` | Exactly one of `roleRef`, `anyone: true` (every State, signed in or not) and `authenticated: true` (every State that is signed in). |
| `access` | `allowed` or `denied`. |
| `objects` | `own` or `any` (default). For an allowed rule on an Interaction that addresses one Entity instance: `own` means only instances the acting Principal owns. |
| `basis` | `stated`: the application's owner or documentation says so. `assumed` (default): you concluded it. |
| `note` | Free text, such as where a stated rule comes from. |
| `provenance` | Optional. Who wrote the rule and whether it is verified, when that differs from the Interaction's [provenance](identifiers.md#provenance-how-much-should-we-trust-this): a person (`manual`), the application's documentation (`documented`, with the document as `source`) or a tool (`inferred`). Without it, the Interaction's provenance covers the rule. |

`basis` says what the rule rests on, and `provenance` says who recorded it. A language model that reads the API documentation writes `"basis": "stated"` with origin `documented`. One that concludes a rule from names writes `"basis": "assumed"` with origin `inferred`, and `WASMS-L103` reports the rule until a person verifies it. The rules decide the same with or without provenance.

How the rules decide for a State:

1. Rules that name one of the State's Roles decide first. One Role that is `allowed` is enough.
2. Without such a rule, an `authenticated` rule decides for a State that is signed in.
3. Without that, an `anyone` rule decides.
4. A State that no rule covers has no stated intention, and nothing is concluded about it.

A State without a Principal and without Roles is anonymous, and only `anyone` rules apply to it. To deny everyone who is not listed, end the list with `{ "who": { "anyone": true }, "access": "denied" }`.

`wasms analyze` compares the rules with the Observations. `WASMS-A017` reports a State that got in where it should not, or reached another user's object where only its own are meant. `WASMS-A018` notes a State that was denied where it should get in ([Analysis Rules](analysis-rules.md)). `wasms matrix` marks such cells with `!`. In `@wasms/core`, `intendedAccess(interaction, state)` gives the intention for a State and `accessMismatches(graph, interaction)` the contradictions.

`Role.entitlements` stays free text for people. The tools read `intendedAccess`.

---

**Next:** [States, Sessions & Contexts](state.md) — connecting Principals to live sessions and request headers.
