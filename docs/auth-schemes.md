# Auth Schemes

An **Auth Scheme** describes *how* an application authenticates callers and *where* session identifiers travel on the wire. Interfaces list the schemes they accept (`authSchemeRefs`), and States name the scheme they use (`authSchemeRef`).

## Properties

| Property | Purpose |
| --- | --- |
| `type` | Required. Term from [`registry/auth-scheme-types.json`](../registry/auth-scheme-types.json): `session-cookie`, `bearer-token`, `oauth2`, `oidc`, `api-key`, `basic`, `digest`, `saml`, `ntlm`, `mtls`, `ws-security`. |
| `sessionIdentifiers` | Where the actor-identifying token or cookie appears on the wire: `{ location: header \| cookie \| query \| body, name, valuePrefix?, valuePattern? }`. |
| `loginWorkflowRef` | Optional link to the standard login Workflow for this scheme. |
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
