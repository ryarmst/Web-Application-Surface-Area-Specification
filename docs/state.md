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
  "roleRefs": ["acme:shop:role:customer"],
  "principalRef": "acme:shop:principal:customer-a",
  "request": {
    "inputs": [
      {
        "name": "Authorization",
        "description": "Bearer session token issued by login.",
        "location": "header",
        "required": true,
        "data": { "fieldRef": "acme:shop:data:Session.token", "role": "read" }
      }
    ]
  },
  "attributes": {
    "authMechanism": "bearer-jwt",
    "sessionIdleTimeoutMinutes": 30
  }
}
```

- `roleRefs` — the Roles active in this state, referencing Application [Role](roles-and-principals.md) objects. The axis of an authorization matrix. Omit/empty for anonymous.
- `principalRef` — optional concrete acting identity ([Principal](roles-and-principals.md)) when a specific test user matters (credentials, ownership for IDOR). Omit for an abstract role-only state.
- `request.inputs` — ambient request-shaping [Inputs](forms.md#body-form-and-multipart-parameters) applied to every request in this state (an Authorization header, a CSRF cookie). Each Input names a `location` and supplies its value in one of three ways: a literal `value`, a runtime expression `from` (e.g. `$principal.credential.secretRef` for a static credential), or a `data.fieldRef` the executor resolves at run time (e.g. a session token a login Workflow writes to `Session.token`). Fully listed; not merged.
- `attributes` — free-form for everything else: auth mechanism, session properties, feature flags, localization, proxy/edge behaviour. Adopt keys as needed.

### Populating a value

The three value sources cover the common cases:

- **Static credential** (API key, basic auth): `from: "$principal.credential.secretRef"`.
- **Dynamic session token** (issued by login): bind `data.fieldRef` to the field a login [Workflow](workflows.md) produces (e.g. `Session.token`); the executor injects the live value. This is the bridge from Principal credentials → Workflow outputs → the header sent on every subsequent request.
- **Fixed value**: a literal `value` (may embed `${var}` or `{$expr}`).

A State may be a pure role abstraction (`roleRefs` only, no `principalRef` and no `request`): "acting as this role; the runtime supplies credentials." Add a `principalRef` when you need a specific identity — for example the two same-role Principals an IDOR test compares.

## Where States are referenced

| Site | Field | Meaning |
| --- | --- | --- |
| Application | `states` / `stateRefs` | Shared States reused across Interfaces |
| Interface | `states` / `stateRefs` | States available on this Interface |
| Observation | `stateRef` (required) | The single State the observation was made under |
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
