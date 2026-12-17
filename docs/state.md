# States, sessions and Contexts

A State is an actor: who is sending requests and with which session. Every Observation names one. A Context is a condition that holds alongside the actor, such as the account's tenant or MFA enrolment.

## State

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/state.json",
  "id": "st_01M8QEDC0C000000000000000C",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Customer A",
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
    "reauthenticateOn": [{ "condition": "$statusCode == 401" }]
  },
  "request": {
    "inputs": [{ "location": "header", "name": "Authorization", "expression": "Bearer {$session.accessToken}" }]
  },
  "provenance": { "origin": "manual", "verified": true, "confidence": 1 }
}
```

| Property | Meaning |
| --- | --- |
| `principalRef`, `roleRefs` | The identity and its Roles. An anonymous State has neither. The Roles should match the Principal's (`WASMS-L104`). |
| `authSchemeRef` | How this State authenticates ([auth-schemes.md](auth-schemes.md)). |
| `establishedBy` | The Workflow that creates the session, with bindings for its inputs. |
| `session` | `expiresAfterSeconds`, `refreshWorkflowRef`, `reauthenticateOn` and `loggedOutSignature` (Criteria). |
| `request.inputs` | Values every request in this State carries, such as an `Authorization` header or session cookie. They need `location` and `name`. |
| `attributes` | Free-form notes. |

States are never merged or inherited. If requests need different credentials or headers, that is a different State.

## Sessions

`establishedBy` connects a State to its login. A tool that needs a Customer A session runs the named Workflow with the bindings, then reads the Workflow's outputs as `$session.<output>`. The login Workflow in the example declares `outputs: {"accessToken": …}`, so the State can send `Bearer {$session.accessToken}`. The linter checks that every `$session` name is an output of the establishing Workflow (`WASMS-L013`).

The session ends when a response matches `reauthenticateOn` or `loggedOutSignature`, or after `expiresAfterSeconds`; a tool then runs `refreshWorkflowRef` if there is one, or `establishedBy` again.

A State with a Principal but neither `establishedBy` nor request inputs is reported at the `scan-ready` level (`WASMS-L203`). A static credential such as an API key needs no Workflow: put `$secrets.<handle>` in a request input.

Secrets are never stored in the graph. `$secrets.<handle>` is resolved from an external store by whatever runs the request.

## Contexts

A Context is a labelled condition: a `dimension` from `registry/context-dimensions.json` (`tenant`, `mfa`, `feature-flag`, `locale`, `device`, `subscription`, `environment`) and a `value`.

```json
{ "$schema": "https://wasms.dev/schemas/0.6/core/context.json", "id": "ctx_…", "applicationRef": "app_…", "name": "MFA enrolled", "dimension": "mfa", "value": "totp", "provenance": { "origin": "manual", "verified": true, "confidence": 1 } }
```

Observations list the Contexts that held in `contextRefs`; preconditions can require them with `contextsAllOf`; Workflow steps can set them with `contextRefs`. In 0.6 a Context is a label only: it carries no request inputs. If a condition changes the request itself, model it as a separate State.

## Applicable States

An Interface may list `applicableStateRefs`, the States expected to use it. The authorization matrix shows those columns as untested when no Observation covers them; States outside the list show as not applicable. Without the list, every State applies. The linter reports an applicable State never observed on an Interface (`WASMS-L205`).
