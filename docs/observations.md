# Observations

An Observation records one way an Interaction behaved: which State sent the request, with which inputs, what came back, and what that means for authorization. An Interaction usually has several, one per actor and variant, and the authorization matrix is built from them.

This Observation from the Acme Store records customer A asking for customer B's order:

```json
{
  "id": "obs_01M8QEDC1C000000000000001C",
  "name": "Another customer's order",
  "description": "Returns 404 instead of 403 so that order existence is not disclosed.",
  "stateRef": "st_01M8QEDC0C000000000000000C",
  "inputs": [{ "parameter": "orderId", "roleRelative": { "ownership": "other", "entityRef": "ent_…0H" } }],
  "response": {
    "status": 404,
    "signature": [
      { "condition": "$statusCode == 404" },
      { "context": "$response.body", "condition": "not_found", "type": "regex" }
    ]
  },
  "disposition": "denied",
  "evidence": [{ "ref": "sha256:094a2d41…", "role": "representative", "pinned": true }]
}
```

`id` and `stateRef` are required; everything else is optional.

## Properties

| Property | Meaning |
| --- | --- |
| `stateRef` | The actor ([state.md](state.md)). |
| `contextRefs` | Contexts that held, such as an MFA-enrolled account. |
| `variables` | Values shared by several inputs (below). |
| `inputs` | Request values and where they come from. |
| `response` | What came back, and how to recognise it. |
| `outputs` | Named values extracted from the response. |
| `outcomes` | Effects: `create`, `read`, `update`, `delete`, `search`, `authenticate`, `deauthenticate`, `authorize`, `state-change`, `side-effect`, `other`, with the Entity affected and States produced or cleared. |
| `fieldAccess` | Field-level authorization. |
| `disposition` | The authorization result. |
| `controlRef` | The Control responsible for a `blocked` or `rate-limited` result. |
| `evidence` | Exchanges that show this behaviour. |
| `provenance` | Overrides the Interaction's provenance. |

## Inputs

An Input names its target, either `parameter` (a parameter of the Interaction) or `location` plus `name` (used by State request inputs, such as a header), and exactly one value source:

| Source | Example | Meaning |
| --- | --- | --- |
| `literal` | `"literal": "alice@acme-store.test"` | The value as observed. Never interpolated. |
| `expression` | `"expression": "$secrets.acme-store/customer-a"` | A runtime expression or template ([expressions.md](expressions.md)). |
| `computed` | `{"fn": "sha256", "args": {…}}` | Computed per request by a registered function. |
| `roleRelative` | `{"ownership": "other", "entityRef": "ent_…"}` | A value owned by the acting Principal (`self`), another Principal (`other`) or anyone (`any`), taken from Principal `owns`. Drives IDOR tests. |
| `generated` | `{"strategy": "random"}` | A fresh value at run time. |
| `fuzz` | `{"payloadSet": "sqli"}` | An insertion point; the engine supplies payloads. |
| `external` | `{"prompt": "Current TOTP code"}` | Supplied by the tester at run time. |
| `variable` | `"variable": "password"` | A Variable declared on this Observation. |

Inputs may also give `shapeRef` or an inline `shape`, `entityRef` and `bodyPath`. If both the Input and its parameter name a standalone Shape, they must agree (`WASMS-L008`). An Input for a Shape with `tracking: secret` must not use `literal` (`WASMS-L011`).

Variables hold one value that feeds several inputs, such as a password and its confirmation. A Variable has a `name`, optional Shape, and one value source. Inputs use it with `"variable": "<name>"`, and expressions with `$vars.<name>`. Declare a Variable only when it is shared; a single-use value belongs on the Input.

## Response

```json
"response": {
  "status": 200,
  "contentType": "application/json",
  "body": { "shapeRef": "shp_01M8QEDC0Q000000000000000Q" },
  "headers": [],
  "redirectLocation": "https://…",
  "signature": [{ "condition": "$statusCode == 200" }]
}
```

`signature` is a list of Workflow Criteria ([workflows.md](workflows.md#criteria)) that recognise this outcome, so a scanner can tell a denied response from an allowed one. An Interface can declare default signatures per disposition in `defaultSignatures`, which apply to all of its Interactions:

```json
"defaultSignatures": { "denied": [{ "condition": "$statusCode == 403" }], "not-found": [{ "condition": "$statusCode == 404" }] }
```

A `denied` Observation with no signature of its own and no Interface default is reported at the `scan-ready` level (`WASMS-L202`).

## Outputs

An output is a named value extracted from the response, used by Workflows (`$steps.<step>.outputs.<name>`) and for data flow:

```json
"outputs": [
  { "name": "accessToken", "from": { "location": "body", "path": "/accessToken" }, "shapeRef": "shp_…0M" },
  { "name": "code", "from": { "location": "header", "name": "Location", "regex": "[?&]code=([^&]+)" } }
]
```

`from.location` is `body`, `header`, `cookie`, `status` or `url`. `path` is a JSON Pointer (or XPath for XML bodies); `name` is the header or cookie name; `regex` captures group 1. An output may record an observed `literal`. The whole body is described by `response.body`, never as an output.

## Dispositions

| Disposition | Meaning |
| --- | --- |
| `allowed` | The action succeeded for this actor. |
| `denied` | Refused for authorization reasons, whatever the status code (a 404 that hides existence is `denied`). |
| `not-found` | The target does not exist. |
| `invalid` | Rejected as malformed. |
| `error` | Server error. |
| `rate-limited` | Throttled; name the Control in `controlRef`. |
| `redirected` | Redirected, for example to a login page. |
| `blocked` | Stopped by a Control such as a WAF; name it in `controlRef`. |
| `partial` | Allowed with some data withheld, such as GraphQL field errors. |
| `other` | None of the above; explain in `description`. |

## Field access

`fieldAccess` records authorization below the object level (broken object property level authorization and mass assignment) as JSON Pointers into the body:

```json
"fieldAccess": {
  "response": [
    { "path": "/email", "observed": "present" },
    { "path": "/internalNotes", "observed": "absent", "description": "Present in the admin view only." }
  ],
  "request": [
    { "path": "/displayName", "observed": "accepted" },
    { "path": "/role", "observed": "ignored", "description": "Silently dropped." }
  ]
}
```

Response fields are `present` or `absent`; request fields are `accepted`, `ignored` or `rejected`. The body Shape stays the same for every actor; `fieldAccess` says which parts each actor sees or may set.

## Evidence

Each `evidence` entry is `{ref, role?, pinned?, description?}`. `ref` is an exchange hash. `role` is `first`, `latest`, `representative` or `disposition-change`, matching the retention policy in [evidence.md](evidence.md). Pinned exchanges are never purged.
