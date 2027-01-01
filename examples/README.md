# WASMS 0.6 Examples

Four complete, real-world-style WASMS 0.6 models—each validating and linting clean at every readiness level (`error`, `mapped`, and `scan-ready`), with verified content-addressed HAR evidence.

| Example | Protocol(s) | What it demonstrates |
| --- | --- | --- |
| [**`simple-spa`**](simple-spa/index.md) | `rest` + `document` | **Acme Store:** React SPA (`client` block) + REST API, Bearer-token login Workflow (`establishedBy`), IDOR checks via `roleRelative` inputs, `fieldAccess` (mass assignment / BOPLA), Cloudflare WAF & login rate-limit Controls, behavioral and vulnerability Findings, and 4 redacted HAR exchanges. |
| [**`graphql-api`**](graphql-api/index.md) | `graphql` | **Bookshelf:** Single `/graphql` endpoint with API-key States, HTTP `200` GraphQL error signatures (`jsonpath`), field-level authorization (`partial`), an Automatic Persisted Query (`documentHash`), a disabled introspection Finding, and an outbound webhook (`direction: "outbound"`, `triggeredBy`, `outboundRef`) on an Interface of the receiving side. |
| [**`soap-service`**](soap-service/index.md) | `soap` | **Acme Billing:** SOAP 1.1 service with WS-Security `UsernameToken`, XML Shapes, XPath SOAP fault signatures, and XXE/DTD Findings. |
| [**`oauth-flow`**](oauth-flow/index.md) | `document` + `rest` | **Acme ID:** Full OAuth 2.0 Authorization Code + PKCE flow across an IdP, web client, and resource API; `grant_type` discriminator on `/oauth2/token`; refresh-token Workflow; MFA Context label; `redirect_uri` vulnerability Finding. |

## Browsing the Files

Each example uses the standard 0.6 export layout ([Identifiers, References & Files](../docs/identifiers.md#export-folder-layout)): one folder per object type, permanent ID-based filenames, redacted HAR exchanges in `evidence/`, and a generated **`index.md`** mapping every ID to its human-readable name. Start with each example's `index.md`—or load all four interactively in the browser Explorer (`npm run dev`).

## Trying the CLI on an Example

```bash
npx wasms validate examples/simple-spa
npx wasms lint examples/simple-spa --level scan-ready
npx wasms matrix examples/simple-spa
```
