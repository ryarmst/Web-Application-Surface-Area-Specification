# State

A **State** is a named, self-contained set of conditions under which Interactions occur: the principal/role, and the request-shaping headers and cookies applied while in that state.

State replaces the older Context + inherited `scopedContext` model. There is **no inheritance and no merge**. Each State is fully specified and referenced explicitly. This keeps Interfaces easy to define and read: to know what a request looks like in a given state, you read exactly one State object.

## Why no inheritance

The previous model let contextual defaults cascade Application → Interface → Interaction and merge. Array fields (headers, cookies) replaced wholesale, which made it easy to silently drop an inherited auth header. The replacement rule is blunt: **if a capability needs a different header, credential, or condition, define a new State.** States are reusable by reference, so shared principals (an `admin`) are defined once at Application scope and referenced from multiple Interfaces.

## Shape

```json
{
  "id": "acme:shop:state:authenticated",
  "name": "authenticated-user",
  "description": "A logged-in customer session established via the login interaction.",
  "roles": ["customer"],
  "request": {
    "headers": [
      {
        "name": "Authorization",
        "description": "Bearer token issued by login.",
        "required": true,
        "fieldRef": "acme:shop:data:Session.token"
      }
    ],
    "cookies": []
  },
  "attributes": {
    "authMechanism": "bearer-jwt",
    "sessionIdleTimeoutMinutes": 30
  }
}
```

- `roles` — coarse principal labels; the axis of an authorization matrix. Omit/empty for anonymous.
- `request.headers` / `request.cookies` — what automation applies to requests in this state (supports request construction). Fully listed; not merged.
- `attributes` — free-form for everything else: auth mechanism, session properties, entitlements, feature flags, localization, proxy/edge behaviour. Adopt keys as needed.

## Where States are referenced

| Site | Field | Meaning |
| --- | --- | --- |
| Application | `states` / `stateRefs` | Shared States reused across Interfaces |
| Interface | `states` / `stateRefs` | States available on this Interface |
| Observation | `stateRef` / `stateRefs` | State the observation was made under |
| Precondition | `statesAnyOf` / `statesAllOf` | States required to attempt the Interaction |
| Outcome | `producesState` / `clearsState` | State established or cleared (e.g. login / logout) |

An Observation's `stateRef` MUST resolve to a State available on its Interface (see [validation.md](validation.md)).

## State vs `when` vs Precondition vs disposition

These are distinct on purpose:

- **State** — *who/what condition* the request runs under (principal, applied headers). Ambient.
- **Observation `when`** — *input-shaped* discriminator between sibling observations under the **same** State (e.g. `target=other-user`, `quantity=0`). Never put principal/role here.
- **Precondition** — what must be true to *attempt* the Interaction (required States and/or prior Interactions).
- **Observation `disposition`** — the *result* of the attempt (`allowed`, `denied`, `not-found`, `invalid`, `error`, `other`).

Example — the same delete-user Interaction, two observations:

```json
"observations": [
  {
    "id": "acme:shop:iface:rest-api:delete-user:obs:self",
    "description": "Customer deletes their own account.",
    "stateRef": "acme:shop:state:authenticated",
    "disposition": "allowed",
    "outcomes": [
      { "description": "Account marked deleted.", "effect": "delete", "entityRef": "acme:shop:data:User" }
    ]
  },
  {
    "id": "acme:shop:iface:rest-api:delete-user:obs:other-denied",
    "description": "Customer attempts to delete a different account.",
    "stateRef": "acme:shop:state:authenticated",
    "when": { "target": "other-user" },
    "disposition": "denied"
  }
]
```

Reading the two `stateRef` + `disposition` pairs across all Interactions yields the authorization matrix.
