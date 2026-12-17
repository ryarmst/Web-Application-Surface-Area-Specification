# Auth schemes

An Auth Scheme describes how an application authenticates. Interfaces list the schemes they accept (`authSchemeRefs`), and States name the one they use (`authSchemeRef`).

| Property | Meaning |
| --- | --- |
| `type` | From `registry/auth-scheme-types.json`: `session-cookie`, `bearer-token`, `oauth2`, `oidc`, `api-key`, `basic`, `digest`, `saml`, `ntlm`, `mtls`, `ws-security`. |
| `sessionIdentifiers` | Where the value that identifies the actor travels: `{location: header | cookie | query | body, name, valuePrefix?, valuePattern?}`. |
| `loginWorkflowRef` | The Workflow that signs in. |
| `oauth2` | OAuth 2.0 and OpenID Connect metadata (below). |

## Session identifiers

Importers use `sessionIdentifiers` to attribute traffic to Principals. For each request they hash the value found at the declared location and match it to the Principal whose session produced it. The raw value is never written to the graph.

```json
{
  "type": "bearer-token",
  "sessionIdentifiers": [{ "location": "header", "name": "Authorization", "valuePrefix": "Bearer " }],
  "loginWorkflowRef": "wf_01M8QEDC110000000000000011"
}
```

## OAuth 2.0

The `oauth2` block records what the authorization server advertises and what the client uses:

| Property | Content |
| --- | --- |
| `issuer`, `authorizationEndpoint`, `tokenEndpoint`, `userinfoEndpoint`, `jwksUri`, `endSessionEndpoint` | URLs. |
| `clientId`, `clientType` | `public` or `confidential`. |
| `grantTypes` | `authorization_code`, `client_credentials`, `refresh_token`, `implicit`, `password`, `device_code`, JWT bearer, token exchange. |
| `responseTypes`, `scopes` | As used. |
| `pkce`, `pkceMethods` | Whether PKCE is used, and `S256` / `plain`. |
| `redirectUris` | Registered redirect URIs. |
| `stateParameterUsed`, `nonceUsed` | Whether the client sends them. |

The flow itself is a Workflow with `standardFlow: "oauth2-authorization-code"` over `document` navigations (authorize, login form, callback) and a REST token call. The [OAuth example](../examples/oauth-flow) models authorization code with PKCE, a token refresh Workflow, and a State whose session lasts five minutes and refreshes through `session.refreshWorkflowRef`.
