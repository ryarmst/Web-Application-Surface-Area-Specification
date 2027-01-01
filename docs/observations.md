# Observations

An **Observation** records one concrete behavioral variant of an Interaction: **who** sent the request (`stateRef`), **what** inputs were sent, **what** came back (`response`, `outputs`, `fieldAccess`), **what changed** (`outcomes`), and the resulting **`disposition`**.

Most Interactions have several Observations—for instance, Anonymous vs. Customer A (own object) vs. Customer A (another user's object) vs. Admin. Comparing Observations across Interactions is how WASMS builds the **authorization matrix**.

> **Observation vs. Finding:** An **Observation** records what happened on one Interaction under one State (*"Customer A got 404 when requesting Bob's order"*). A **Finding** records a higher-level conclusion or vulnerability (*"Other customers' orders return 404 to prevent existence disclosure"* or *"IDOR on order lookup"*). See [Findings](findings.md).

---

## Example: Recording an IDOR Check

Here is an Observation from `examples/simple-spa` where Customer A tries to read another customer's order:

```json
{
  "id": "obs_01M8QEDC1C000000000000001C",
  "name": "Another customer's order",
  "description": "Returns 404 instead of 403 so that order existence is not disclosed.",
  "stateRef": "st_01M8QEDC0C000000000000000C",
  "inputs": [
    {
      "parameter": "orderId",
      "roleRelative": {
        "ownership": "other",
        "entityRef": "ent_01M8QEDC0H000000000000000H"
      }
    }
  ],
  "response": {
    "status": 404,
    "signature": [
      { "condition": "$statusCode == 404" },
      { "context": "$response.body", "condition": "not_found", "type": "regex" }
    ]
  },
  "disposition": "denied",
  "evidence": [
    {
      "ref": "sha256:094a2d41…",
      "role": "representative",
      "pinned": true
    }
  ]
}
```

Only `id` and `stateRef` are structurally required; fill in the rest as you observe more.

## All Observation Fields

| Property | What it records |
| --- | --- |
| `stateRef` | *(Required)* The acting State ([States, Sessions & Contexts](state.md)). |
| `contextRefs` | Optional Context labels that held (e.g., MFA enrolled, EU tenant). |
| `inputs` | Request values and where each value comes from. |
| `variables` | Optional shared dynamic values reused by two or more `inputs`. |
| `response` | Wire response details and machine-checkable `signature` criteria. |
| `outputs` | Named values extracted from the response for Workflows and data flow. |
| `outcomes` | Side effects (`create`, `read`, `update`, `delete`, `authenticate`, `deauthenticate`, `state-change`, …), affected `entityRef`, and States produced or cleared. `outboundRef` names an outbound Interaction that the application sent as a consequence, such as a webhook ([Protocols](protocols.md#direction-requests-the-application-sends)). |
| `fieldAccess` | Field-level authorization (BOPLA / mass assignment). |
| `disposition` | Request-level authorization/behavior verdict. |
| `controlRef` | The Control responsible when `disposition` is `blocked` or `rate-limited`. |
| `evidence` | References to HAR exchanges supporting this Observation. |
| `detection` | Set when an automated scan produced the Observation: tool, job, test case, payload ([Findings](findings.md#write-back-from-scans)). |
| `provenance` | Optional override of the parent Interaction's provenance. |

---

## Inputs & Value Sources

Each **Input** names its target—either `parameter` (linking to an Interaction parameter) or `location` + `name` (used for ambient headers/cookies on a State)—and **exactly one** value source:

| Source | Example | When to use it |
| --- | --- | --- |
| `literal` | `"literal": "alice@acme-store.test"` | Fixed or observed value. **Never interpolated** (safe for `${7*7}` or `{$x}` payloads). |
| `expression` | `"expression": "$secrets.acme-store/customer-a"` | Dynamic runtime lookup or template ([Expressions](expressions.md)). |
| `computed` | `{"fn": "sha256", "args": {…}}` | Value computed per request (PKCE challenge, HMAC, CSRF extraction, timestamp). |
| `roleRelative` | `{"ownership": "other", "entityRef": "ent_…"}` | Picks an Entity ID from `Principal.owns`: `self` (acting user), `other` (different user), or `any`. Drives IDOR testing. |
| `generated` | `{"strategy": "random"}` | Fresh value generated at run time (`uuid`, `random`, `unique-email`, `pkce-verifier`). |
| `fuzz` | `{"payloadSet": "sqli"}` | Injection point where a scanner supplies payloads. |
| `external` | `{"prompt": "Current TOTP code"}` | Supplied interactively by a human tester at run time. |
| `variable` | `"variable": "password"` | Points to an Observation Variable when one dynamic value feeds multiple inputs. |

**Important guardrails:**
- Inputs may optionally specify `shapeRef` / inline `shape`, `entityRef`, and `bodyPath`. If both the Input and its parameter specify a standalone `shapeRef`, they must match (`WASMS-L008`).
- Never store a `literal` for a Shape marked `tracking: "secret"` (`WASMS-L011`)—use `$secrets.<handle>`, `$session.…`, or `external`.
- **Keep `variables` rare:** Declare an Observation Variable only when the *same* dynamic value must go into two or more inputs (such as `password` + `confirmPassword`, or a PKCE `verifier` reused in a Workflow output). For single-use values, put the value source directly on the Input.

---

## Response & Recognition Signatures

```json
"response": {
  "status": 200,
  "contentType": "application/json",
  "body": { "shapeRef": "shp_01M8QEDC0Q000000000000000Q" },
  "headers": [],
  "redirectLocation": "https://…",
  "signature": [
    { "condition": "$statusCode == 200" }
  ]
}
```

A **`signature`** is a list of [Criteria](criteria.md) (all must match) that tells an automated tool how to recognize this response on replay—crucial because real apps don't always return `403` for denial (some return `404`, `302 /login`, or `200` with an error JSON body).

To avoid repeating the same signature on every Observation, declare **`defaultSignatures`** on the Interface:

```json
"defaultSignatures": {
  "denied": [{ "condition": "$statusCode == 403" }],
  "not-found": [{ "condition": "$statusCode == 404" }]
}
```

A `denied` Observation with neither its own `response.signature` nor an Interface default is flagged at the `scan-ready` lint level (`WASMS-L202`).

For `unauthenticated`, a signature can also come from the State (`session.loggedOutSignature`) or from the Auth Scheme (`unauthenticatedSignature`), since the response to a missing or expired session is usually the same on every Interface that uses the scheme ([Auth Schemes](auth-schemes.md#telling-expiry-from-denial)).

---

## Outputs (Named Extractions)

Use **`outputs`** only for specific values you want to extract for later Workflow steps (`$steps.<stepId>.outputs.<name>`) or cross-endpoint data-flow tracking. Describe the overall response body in `response.body`, not as an output.

```json
"outputs": [
  {
    "name": "accessToken",
    "from": { "location": "body", "path": "/accessToken" },
    "shapeRef": "shp_01M8QEDC0M000000000000000M"
  },
  {
    "name": "code",
    "from": { "location": "header", "name": "Location", "regex": "[?&]code=([^&]+)" }
  }
]
```

- `from.location`: `body`, `header`, `cookie`, `status`, or `url`.
- `from.path`: JSON Pointer (JSON) or XPath (XML).
- `from.name`: Header or cookie name.
- `from.regex`: Regular expression whose capture group 1 is extracted.

---

## Dispositions

Every Observation summarizes the authorization/behavioral outcome with one `disposition`:

| Disposition | Meaning |
| --- | --- |
| `allowed` | Action succeeded for this State. |
| `unauthenticated` | Refused because no valid session was presented: none was sent, or it expired or was revoked. Typically `401`, or a redirect to login. |
| `denied` | Refused for authorization reasons although the session was valid, regardless of HTTP status (e.g., a `404` hiding another user's record is `denied`). |
| `not-found` | Target genuinely does not exist. |
| `invalid` | Rejected as malformed or invalid input (e.g., `400`, `415` or `422`). |
| `error` | Server error (`5xx` or unhandled fault). |
| `rate-limited` | Throttled by a Control; set `controlRef`. |
| `redirected` | Redirected elsewhere (e.g., `302` to login or OAuth callback). |
| `blocked` | Stopped by a WAF or bot defence; set `controlRef`. |
| `partial` | Succeeded partially with some fields withheld (common in GraphQL). |
| `other` | None of the above; explain in `description`. |

`unauthenticated` and `denied` are separate because a scanner must react to them differently. On `unauthenticated` it re-establishes the session and retries; on `denied` it records an authorization result. Use `unauthenticated` for the Anonymous State on an Interaction that requires sign-in.

---

## Field-Level Authorization (`fieldAccess`)

Some authorization rules apply **per field** rather than per request—such as **BOPLA** (an admin sees `/internalNotes`, a customer doesn't) or **mass assignment** (sending `/role` in a profile update is silently ignored or accepted).

Record these as JSON Pointers in `fieldAccess` while keeping the same `response.body` Shape across all actors:

```json
"fieldAccess": {
  "response": [
    { "path": "/email", "observed": "present" },
    { "path": "/internalNotes", "observed": "absent", "description": "Admin view only." }
  ],
  "request": [
    { "path": "/displayName", "observed": "accepted" },
    { "path": "/role", "observed": "ignored", "description": "Silently dropped by server." }
  ]
}
```

- `response[].observed`: `present` or `absent`.
- `request[].observed`: `accepted`, `ignored`, or `rejected`.

---

## Linking Evidence

Each entry in `evidence` links to an exchange in `evidence/<hex>.json`:

```json
{
  "ref": "sha256:094a2d41…",
  "role": "representative",
  "pinned": true,
  "description": "404 returned when Alice requests Bob's order."
}
```

`role` is `first`, `latest`, `representative`, or `disposition-change`. Setting `pinned: true` protects the exchange from automatic retention pruning ([Evidence](evidence.md)).

---

**Next:** [Expressions & Value Sources](expressions.md) — runtime expressions, escaping, and computed values.
