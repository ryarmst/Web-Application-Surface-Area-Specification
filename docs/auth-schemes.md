# Auth Schemes

An **Auth Scheme** describes *how* an application authenticates callers and *where* session identifiers travel on the wire. Interfaces list the schemes they accept (`authSchemeRefs`), and States name the scheme they use (`authSchemeRef`).

## Properties

| Property | Purpose |
| --- | --- |
| `type` | Required. Term from [`registry/auth-scheme-types.json`](../registry/auth-scheme-types.json): `session-cookie`, `bearer-token`, `oauth2`, `oidc`, `api-key`, `basic`, `digest`, `saml`, `ntlm`, `mtls`, `ws-security`. |
| `sessionIdentifiers` | Where the actor-identifying token or cookie appears on the wire: `{ location: header \| cookie \| query \| body, name, valuePrefix?, valuePattern?, rotation?, cookie? }`. A `body` location includes SOAP headers, where `name` is an element such as `wsse:Username`. `cookie` holds the attributes that decide when browsers send a cookie: `sameSite`, `secure`, `httpOnly`, `domain`, `path`. |
| `companionTokens` | Values that travel with the session and must be copied from a response into later requests, such as anti-CSRF tokens (below). |
| `csrf` | How the application tells its own requests from forged ones: what it relies on, what a request without it gets, and which Interactions are exempt ([below](#csrf-defences-csrf)). |
| `loginWorkflowRef` | Optional link to the standard login Workflow for this scheme. |
| `sessionCheck` | A request that succeeds for any valid session, used to tell an expired session from an authorization denial (below). |
| `unauthenticatedSignature` | Criteria that recognise the response to a request without a valid session, on any Interface using this scheme. |
| `oauth2` | Optional OAuth 2.0 / OpenID Connect metadata (below). |

---

## Traffic Attribution (`sessionIdentifiers`)

When importing proxy history from Burp or HAR files, importers need to figure out *which test user* sent each request. `sessionIdentifiers` tells the importer where to look:

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/auth-scheme.json",
  "id": "auth_01M8QEDC050000000000000005",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Bearer token",
  "type": "bearer-token",
  "sessionIdentifiers": [
    {
      "location": "header",
      "name": "Authorization",
      "valuePrefix": "Bearer "
    }
  ],
  "loginWorkflowRef": "wf_01M8QEDC110000000000000011",
  "provenance": {
    "origin": "observed",
    "verified": true,
    "confidence": 1
  }
}
```

Importers strip `valuePrefix`, **hash** the observed token/cookie value, and match that hash to a Principal—so raw session tokens are never written to the graph.

---

## Telling Expiry from Denial

During an authorization scan, most requests are expected to be refused. A scanner that re-authenticates on every `401` or `403` would log in again after each expected denial, and one that never does would record an expired session as a denial. Two properties let it tell the cases apart:

```json
"sessionCheck": {
  "interactionRef": "int_01M8QEDC0T000000000000000T",
  "successCriteria": [{ "condition": "$statusCode == 200" }],
  "description": "GET /me returns 200 for any signed-in State."
},
"unauthenticatedSignature": [{ "condition": "$statusCode == 401" }]
```

- `sessionCheck` names an Interaction that any valid session may call, usually a profile or "who am I" endpoint, and the [Criteria](criteria.md) its response meets when the session is valid. `observationRef` may name the Observation whose inputs to send. A scanner sends it as the State in question: if the check passes, the earlier refusal was a real `denied`; if it fails, the session has expired and the scanner re-runs the State's `establishedBy` Workflow.
- `unauthenticatedSignature` recognises the `unauthenticated` [disposition](observations.md#dispositions) without a round trip. A State's `session.loggedOutSignature` overrides it for that State, and an Interface's `defaultSignatures.unauthenticated` overrides it for that Interface.

A State that is established by a Workflow and uses a scheme without `sessionCheck` is reported at the `scan-ready` level (`WASMS-L208`).

---

## Rotation and Companion Tokens

`rotation` on a session identifier or companion token says when the server issues a new value:

| `rotation` | Meaning |
| --- | --- |
| `none` | The value is fixed for the life of the session. |
| `on-login` | A new value is issued at each login. |
| `per-response` | Any response may carry a new value, which replaces the old one for later requests. |
| `periodic` | The value is renewed on a schedule, independent of login. |

An engine keeps the latest value it has seen for each session and, for `per-response`, updates it from every response.

`companionTokens` describe values the client must echo back, most often anti-CSRF tokens:

```json
"companionTokens": [
  {
    "name": "csrf",
    "purpose": "csrf",
    "issuedIn": { "location": "cookie", "name": "XSRF-TOKEN" },
    "sendAs": { "location": "header", "name": "X-XSRF-TOKEN" },
    "appliesTo": "state-changing",
    "rotation": "on-login"
  }
]
```

- `issuedIn` uses the same form as an [Output](observations.md#outputs-named-extractions) `from`: `location` (`body`, `header`, `cookie`, `status`, `url`) with `name`, `path` or `regex`.
- `sendAs` gives the `location` (`header`, `cookie`, `query`, `body`) and `name` to send it under.
- `alsoAcceptedAs` lists other places where the server accepts the same value. Many frameworks take a form field or a header.
- `issuedByRefs` names Interactions whose responses hold the value, for a client that has none yet.
- `boundTo` says what the server checks the value against:

| `boundTo` | A value is accepted when it was issued |
| --- | --- |
| `session` | to the same session |
| `user` | to the same Principal, in any session |
| `action` | for this request only, such as a token for each form |
| `none` | to anyone, or not at all. An attacker can then use a token of their own, unless the server takes it from a header only. |

- `appliesTo` is `state-changing` (default: only requests to Interactions whose `safety` is not `safe`) or `all`.

---

## CSRF Defences (`csrf`)

A browser adds a session cookie to a request that another site made it send. `csrf` records how the application notices, and `companionTokens` records the tokens themselves. Without `csrf`, the model does not say.

This is a Rails application. Its pages hold the token in a `meta` element, forms send it as a field, and scripts as a header:

```json
"sessionIdentifiers": [
  { "location": "cookie", "name": "_shop_session", "rotation": "per-response", "cookie": { "sameSite": "lax", "secure": true, "httpOnly": true } }
],
"companionTokens": [
  {
    "name": "authenticity_token",
    "purpose": "csrf",
    "issuedIn": { "location": "body", "regex": "name=\"csrf-token\" content=\"([^\"]+)\"" },
    "sendAs": { "location": "body", "name": "authenticity_token" },
    "alsoAcceptedAs": [{ "location": "header", "name": "X-CSRF-Token" }],
    "boundTo": "session"
  }
],
"csrf": {
  "defenses": ["synchronizer-token", "same-site-cookie"],
  "rejection": { "signature": [{ "condition": "$statusCode == 422" }], "endsSession": true },
  "exemptInteractionRefs": ["int_01M8QEDC0T000000000000000T"],
  "description": "The payment callback is exempt, since the provider has no token."
}
```

| Property | Meaning |
| --- | --- |
| `defenses` | Required. What the server relies on, from the list below. |
| `requiredHeaders` | Headers that state-changing requests must carry: `{ name, value? }`, e.g. `X-Requested-With: XMLHttpRequest`. |
| `rejection.signature` | [Criteria](criteria.md) that recognise the response to a request without the defence. A scanner that forgets the token would otherwise take the refusal for an authorization denial. |
| `rejection.endsSession` | The server also ends or resets the session, so the State has to sign in again. |
| `exemptInteractionRefs` | State-changing Interactions that accept a request without the defence. |
| `description` | Anything else, such as whether a double-submit cookie is signed. |

| Defence | The server checks |
| --- | --- |
| `synchronizer-token` | a token that it keeps with the session or derives from it |
| `double-submit-cookie` | that a cookie and a header or field hold the same value |
| `custom-header` | a header that another site cannot add without a CORS permission |
| `origin-check` | `Origin` or `Referer` |
| `fetch-metadata` | `Sec-Fetch-Site` |
| `same-site-cookie` | nothing. The session cookie's `SameSite` attribute keeps the browser from sending it. |
| `none` | nothing, and a test confirmed it |

**What a test showed** goes where every test result goes: an Observation of the Interaction whose request leaves the token out, and a [Finding](findings.md) with code `csrf-protection` when it was accepted. `WASMS-A016` ([Analysis Rules](analysis-rules.md)) lists the state-changing Interactions that the model leaves open.

**From traffic**, `wasms import` infers the cookie attributes, and the token when a later request sends back a value that a page or a cookie held. `boundTo`, `defenses`, `rejection` and the exemptions need a test, so the importer leaves them out.

---

## OAuth 2.0 & OpenID Connect (`oauth2`)

For OAuth 2.0 / OIDC apps, the `oauth2` block captures the authorization server endpoints and client posture:

| Property | What it records |
| --- | --- |
| `issuer`, `authorizationEndpoint`, `tokenEndpoint`, `userinfoEndpoint`, `jwksUri`, `endSessionEndpoint` | Server endpoint URLs. |
| `clientId`, `clientType` | Client identifier and type (`public` or `confidential`). |
| `grantTypes` | Observed grant types (`authorization_code`, `client_credentials`, `refresh_token`, `implicit`, `password`, `device_code`, JWT bearer, token exchange). |
| `responseTypes`, `scopes`, `redirectUris` | Values observed in use. |
| `pkce`, `pkceMethods` | Whether PKCE is enforced, and observed methods (`S256`, `plain`). |
| `stateParameterUsed`, `nonceUsed` | Whether CSRF `state` and OIDC `nonce` parameters are used. |

The interactive flow itself is modeled as a **Workflow** (`standardFlow: "oauth2-authorization-code"`) chaining `document` navigations (authorize, login form, callback) with a REST token exchange. See [`examples/oauth-flow`](../examples/oauth-flow) for a complete PKCE + refresh-token example.

---

**Next:** [Workflows](workflows.md) — chaining Interactions into executable multi-step flows.
