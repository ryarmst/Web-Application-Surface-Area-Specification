# States, Sessions & Contexts

WASMS uses five small concepts for authentication and actors. Here is how they divide the job:

| Concept | Answers the question… | Example |
| --- | --- | --- |
| **Role** | *What permission level is this?* | `Customer`, `Admin` |
| **Principal** | *Which test account is this?* | `Alice` (username, secret handle, owned Order IDs) |
| **Auth Scheme** | *How does the app authenticate?* | Bearer token in `Authorization`, OAuth 2.0 + PKCE |
| **State** | *Who is calling right now, with what session?* | `Customer A` (Alice + login Workflow + `Authorization` header) |
| **Context** | *What non-header condition also held?* | `EU tenant`, `MFA enrolled` *(label only)* |

---

## State (Actor + Active Session)

A **State** is a complete, self-contained request context—who is calling and which headers/cookies every request carries. Every Observation references exactly one `stateRef`.

**States are never merged or inherited.** If requests need different credentials, headers, or cookies, create a separate State.

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/state.json",
  "id": "st_01M8QEDC0C000000000000000C",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Customer A",
  "description": "Signed in as Alice.",
  "roleRefs": ["rol_01M8QEDC060000000000000006"],
  "principalRef": "prn_01M8QEDC080000000000000008",
  "authSchemeRef": "auth_01M8QEDC050000000000000005",
  "establishedBy": {
    "workflowRef": "wf_01M8QEDC110000000000000011",
    "bindings": [
      { "target": "username", "literal": "alice@acme-store.test" },
      { "target": "password", "expression": "$secrets.acme-store/customer-a" }
    ]
  },
  "session": {
    "expiresAfterSeconds": 3600,
    "reauthenticateOn": [
      { "condition": "$statusCode == 401" }
    ]
  },
  "request": {
    "inputs": [
      {
        "location": "header",
        "name": "Authorization",
        "expression": "Bearer {$session.accessToken}"
      }
    ]
  },
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1
  }
}
```

| Property | Meaning |
| --- | --- |
| `principalRef`, `roleRefs` | The acting identity and its Roles. Omit both for an **Anonymous** State. `roleRefs` should match the Principal's Roles (`WASMS-L104`). |
| `authSchemeRef` | Which Auth Scheme this State uses ([Auth Schemes](auth-schemes.md)). |
| `establishedBy` | The login Workflow (plus input `bindings`) that creates this session. |
| `session` | Lifecycle rules: `expiresAfterSeconds`, `refreshWorkflowRef`, `reauthenticateOn`, and `loggedOutSignature`. |
| `request.inputs` | Ambient headers, cookies, or query parameters sent on every request in this State (each requires `location` and `name`). |
| `attributes` | Optional free-form notes. |

---

## How Sessions Stay Alive (Without Storing Secrets)

```text
State ("Customer A")
  │  1. Run establishedBy Workflow with $secrets.acme-store/customer-a
  ▼
Workflow ("Log in") ──outputs──▶ accessToken
  │  2. Available inside State as $session.accessToken
  ▼
State.request.inputs ──sends──▶ Authorization: Bearer {$session.accessToken}
```

1. **Login:** A tool needing a Customer A session runs `establishedBy.workflowRef` with its `bindings`. The Workflow's named `outputs` become `$session.<name>` inside `State.request.inputs`. The linter verifies every `$session.<name>` matches an output of that Workflow (`WASMS-L013`).
2. **Refresh & re-auth:** When `expiresAfterSeconds` elapses, or a response matches `reauthenticateOn` / `loggedOutSignature`, a tool runs `session.refreshWorkflowRef` (if present) or re-runs `establishedBy`.
3. **Static credentials (API keys):** If there is no login step, omit `establishedBy` and put `"expression": "$secrets.<handle>"` directly in `request.inputs`.
4. **Completeness check:** A State with a `principalRef` but neither `establishedBy` nor `request.inputs` is flagged at `scan-ready` level (`WASMS-L203`).

---

## Contexts (Orthogonal Labels)

Some conditions describe *circumstances* rather than *request headers*—for example, whether an account has MFA enrolled, belongs to an EU tenant, or has a feature flag enabled. Instead of multiplying States for every combination, record these as lightweight **Context** labels:

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/context.json",
  "id": "ctx_01M8Z5KH0D000000000000000D",
  "applicationRef": "app_01M8Z5KH0Y000000000000000Y",
  "name": "MFA enrolled",
  "dimension": "mfa",
  "value": "totp",
  "provenance": {
    "origin": "manual",
    "verified": true,
    "confidence": 1
  }
}
```

- `dimension` draws from [`registry/context-dimensions.json`](../registry/context-dimensions.json) (`tenant`, `mfa`, `feature-flag`, `locale`, `device`, `subscription`, `environment`).
- Attach Contexts via `Observation.contextRefs`, `preconditions.contextsAllOf`, or `WorkflowStep.contextRefs`.
- **Labels only:** In 0.6, a Context never adds headers or cookies. If a condition changes what goes on the wire, model it as a distinct State.

---

## Controlling Authorization-Matrix Columns (`applicableStateRefs`)

If your Application has multiple Interfaces—say, a public Storefront SPA and an internal Admin API—not every State applies to every Interface. List the expected States in `Interface.applicableStateRefs`:
- Listed States with no Observation show as **`UNTESTED`** in `wasms matrix` (and trigger `WASMS-L205` if never observed on the Interface).
- Unlisted States show as **`-`** (not applicable).
- If `applicableStateRefs` is omitted, every State in the Application applies.

---

**Next:** [Auth Schemes](auth-schemes.md) — documenting how authentication works and how importers attribute traffic.
