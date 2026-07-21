# Authoring guide

How to map an application with WASMS 0.3.0 (JSON only).

## Suggested workflow

1. Create the Application document (`org:app`).
2. Define Target Scopes (URL regex for scope, `baseUrl` for execution, port, scheme, TLS, protocol).
3. Draft the Data Model entities/fields you already know; extend as you explore.
4. Add Value Sets for observed enums.
5. Define Roles and Principals, then States that reference them (`roleRefs`, optional `principalRef`). Put shared ones at Application scope. A State can be a pure role abstraction (`roleRefs` only) when you don't want to restate concrete credentials.
6. Create one Interface per distinct Form/surface **per Target Scope** (REST API, GraphQL, …), each with a single `targetScopeRef` and its available States.
7. For each observed capability, add an Interaction with:
   - representation (executable shape)
   - preconditions (required States / prior interactions)
   - one or more observations (stateRef + disposition, plus inputs/outputs/outcomes)
8. Attach Findings where you observe behavioral states (CORS, CSRF posture, …).
9. Reference Technologies from the shared library schema (library files come later).
10. Compose multi-step flows as [Workflows](workflows.md) at Application scope once the Interactions they use exist.

## File layout

See [overview.md](overview.md) for a recommended multi-file tree. Prefer one Interaction per file once an Interface grows.

## Minimal Interaction checklist (REST)

- [ ] `id`, `description`, `name`
- [ ] `representation.method` and `representation.path`
- [ ] Parameters for every `{path}` token
- [ ] `data.fieldRef` on parameters that carry model data
- [ ] `preconditions` when a State or prior call is required
- [ ] At least one `observation` with `stateRef` + `disposition` (and outcomes/outputs where applicable)

## Capturing variants

Do not fork Interactions for every input combination. Add Observations:

```json
"observations": [
  {
    "id": "acme:shop:iface:rest-api:delete-user:obs:self",
    "description": "User deletes own account",
    "stateRef": "acme:shop:state:authenticated",
    "disposition": "allowed",
    "outcomes": [
      {
        "description": "Account marked deleted",
        "effect": "delete",
        "entityRef": "acme:shop:data:User"
      }
    ]
  },
  {
    "id": "acme:shop:iface:rest-api:delete-user:obs:admin",
    "description": "Admin deletes another account",
    "stateRef": "acme:shop:state:admin",
    "when": { "target": "other-user" },
    "disposition": "allowed",
    "outcomes": [
      {
        "description": "Target account deleted",
        "effect": "delete",
        "entityRef": "acme:shop:data:User"
      }
    ]
  },
  {
    "id": "acme:shop:iface:rest-api:delete-user:obs:other-denied",
    "description": "Customer attempts to delete another account",
    "stateRef": "acme:shop:state:authenticated",
    "when": { "target": "other-user" },
    "disposition": "denied"
  }
]
```

## Placeholders and variables (fuzzing, IDOR)

Document a request with abstract values by declaring **Variables** on the Observation and referencing them from Input `value`s with `${name}`. The `provider` tells later automation how to resolve each placeholder.

IDOR: `customer-b` (a `customer`) reading `customer-a`'s record. The State names a concrete Principal (`principalRef`); the victim's id is a `role-relative` variable with `ownership: "other"`; the result is `denied` (if it were `allowed`, that is the finding).

```json
{
  "id": "acme:shop:iface:rest-api:get-user:obs:idor",
  "description": "customer-b reads customer-a's record.",
  "stateRef": "acme:shop:state:customer-b",
  "when": { "target": "other-owner" },
  "variables": [
    {
      "name": "victimUserId",
      "provider": "role-relative",
      "ownership": "other",
      "dataType": "uuid",
      "fieldRef": "acme:shop:data:User.id",
      "description": "Id of a record owned by a different customer (e.g. customer-a's)."
    }
  ],
  "inputs": [
    {
      "name": "userId",
      "description": "Target user id.",
      "parameter": "userId",
      "value": "${victimUserId}",
      "data": { "fieldRef": "acme:shop:data:User.id", "role": "identifier" }
    }
  ],
  "disposition": "denied"
}
```

Fuzzing: mark the injection point with a `fuzz` variable and reference it in the value.

```json
{
  "id": "acme:shop:iface:rest-api:search:obs:fuzz",
  "description": "Fuzz the search term.",
  "stateRef": "acme:shop:state:customer",
  "variables": [
    { "name": "fuzz_q", "provider": "fuzz", "dataType": "string", "description": "Injection payloads." }
  ],
  "inputs": [
    { "name": "q", "description": "Search term.", "parameter": "q", "value": "${fuzz_q}" }
  ],
  "disposition": "allowed"
}
```

## Prior actions before workflows exist

```json
"preconditions": {
  "statesAllOf": ["acme:shop:state:authenticated"],
  "priorInteractions": [
    {
      "interactionRef": "acme:shop:iface:rest-api:login",
      "description": "Valid session established via login",
      "producesState": "acme:shop:state:authenticated"
    }
  ]
}
```

## Findings

```json
{
  "id": "acme:shop:iface:rest-api:finding:cors",
  "name": "cors",
  "state": "reflects-origin-with-credentials",
  "description": "ACA-Origin reflects request Origin when credentials mode included.",
  "status": "observed",
  "provenance": {
    "discoveredAt": "2026-07-20T18:00:00Z",
    "source": "manual-testing",
    "observer": "tester@example.com"
  }
}
```

## Validation

Validate each document against its object schema with any draft 2020-12 JSON Schema validator. A WASMS CLI is not included in 0.1 (see project TODO).
