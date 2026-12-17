# Protocols and Interactions

An Interface has one `protocol`, and each of its Interactions repeats that `protocol` and describes itself in a protocol-specific `representation` (schemas in `schemas/protocols/`). The linter reports an Interaction whose protocol differs from its Interface's (`WASMS-L004`).

| `protocol` | Use for | Representation schema |
| --- | --- | --- |
| `rest` | HTTP APIs, including RPC-style endpoints | `protocols/rest.json` |
| `graphql` | GraphQL over HTTP or WebSocket | `protocols/graphql.json` |
| `soap` | SOAP 1.1 and 1.2 services | `protocols/soap.json` |
| `websocket` | Messages on a WebSocket | `protocols/websocket.json` |
| `document` | HTML pages, redirects, form posts, OAuth callbacks | `protocols/document.json` |
| `x-…` | Anything else; the representation is not checked | none |

An Interface may hold protocol-wide settings in `protocolConfig` (free-form, for example a WSDL or OpenAPI URL, or `"introspection": false`).

## Common Interaction properties

| Property | Meaning |
| --- | --- |
| `safety` | `safe`, `state-changing`, `destructive` or `external-side-effect`. Scanners use it to decide what they may replay. The linter asks for it on non-GET methods (`WASMS-L204`). |
| `doNotFuzz` | Never send generated payloads. |
| `preconditions` | `statesAnyOf`, `statesAllOf`, `rolesAnyOf`, `contextsAllOf`, `priorInteractions`, `priorWorkflows`, `otherRequirements`. |
| `observations` | Recorded behaviour ([observations.md](observations.md)). |
| `externalTests` | Links to tests in other systems: `{system, id, url?, description?}`. |
| `group`, `reviewStatus`, `tags` | Navigation: feature area, mapping progress (`unreviewed`, `in-progress`, `reviewed`, `out-of-scope`), labels. |

## Parameters

`rest`, `document` and `soap` representations list `parameters`; GraphQL lists `variables` and `headers`. An HTTP parameter is:

```json
{
  "name": "orderId",
  "in": "path",
  "presence": "required",
  "shapeRef": "shp_01M8QEDC0N000000000000000N",
  "entityRef": "ent_01M8QEDC0H000000000000000H",
  "hints": { "reflected": false, "injectable": true }
}
```

- `in`: `path`, `query`, `header`, `cookie` or `body`. Body parameters use `bodyPath`, a JSON Pointer for JSON bodies or the field name for form bodies.
- `presence`: `required`, `optional`, `nullable`, `empty-allowed` or `valueless`.
- Exactly one of `shapeRef` (a standalone Shape) or `shape` (inline).
- `semantic`, `entityRef`, `repeatable`, `description`.
- `hints`: insertion-point hints for scanners: `reflected`, `injectable`, `doNotFuzz`, `sinks`, `notes`.

## REST

```json
{
  "method": "POST",
  "path": "/auth/login",
  "requestContentType": "application/json",
  "parameters": [
    { "name": "username", "in": "body", "bodyPath": "/username", "shapeRef": "shp_…0J" },
    { "name": "password", "in": "body", "bodyPath": "/password", "shapeRef": "shp_…0K" }
  ]
}
```

`path` is a template: each `{token}` must have a matching `in: path` parameter, and the reverse (`WASMS-L006`). A representation with a body parameter must give `requestContentType`. `operationId` records the identifier from an OpenAPI document.

`discriminator` separates RPC-style operations that share method, path and content type:

```json
{ "method": "POST", "path": "/api.php", "discriminator": { "in": "query", "nameOrPath": "action", "value": "deleteUser" } }
```

## GraphQL

```json
{
  "path": "/graphql",
  "method": "POST",
  "operationType": "mutation",
  "operationName": "AddBook",
  "document": "mutation AddBook($input: BookInput!) { addBook(input: $input) { id } }",
  "variables": [{ "name": "input", "presence": "required", "shape": { "kind": "json-object", "properties": [] } }]
}
```

`operationType` is `query`, `mutation` or `subscription`. An operation needs `operationName` or, for unnamed and persisted queries, `documentHash` (`sha256:<hex>`); set `persistedQuery: true` for automatic persisted queries. `transport` is `http` (default) or `websocket`. GraphQL servers often return errors with HTTP 200, so denied signatures usually test the body (see the [GraphQL example](../examples/graphql-api)):

```json
{ "context": "$response.body", "condition": "$.errors[0].extensions.code == 'FORBIDDEN'", "type": "jsonpath" }
```

## SOAP

```json
{
  "path": "/ws/BillingService",
  "soapVersion": "1.1",
  "soapAction": "urn:acme:billing:v2#GetInvoice",
  "operation": "GetInvoice",
  "namespace": "urn:acme:billing:v2",
  "style": "document",
  "parameters": [{ "name": "invoiceNumber", "in": "soap-body", "elementPath": "invoiceNumber", "shapeRef": "shp_…" }]
}
```

SOAP parameters are `in` `soap-body`, `soap-header` or `http-header`, located by `elementPath` (slash-separated local names below the operation element). `wsdl` may point at the service description.

## WebSocket

A WebSocket Interaction is one message type: `path`, `direction` (`client-to-server`, `server-to-client` or `bidirectional`), `messageName`, optional `subprotocol`, `contentType`, `discriminator` (`{bodyPath, value}`) and `parameters`.

## Document

The `document` protocol covers what a browser does with HTML: page loads, redirects, form posts and callbacks.

```json
{
  "method": "GET",
  "path": "/oauth2/authorize",
  "navigationKind": "redirect",
  "parameters": [{ "name": "redirect_uri", "in": "query", "shape": { "kind": "string", "semantic": "url" } }]
}
```

`navigationKind` is `page`, `redirect`, `form-post` or `callback`; `route` names the client-side route when it differs from `path`.

A `document` Interface may describe its browser side in a `client` block:

| Property | Content |
| --- | --- |
| `framework` | e.g. `react`, `server-rendered`. |
| `contentSecurityPolicy` | The CSP header as observed. |
| `routes` | Client routes, with the States they require. |
| `storage` | Keys in `localStorage`, `sessionStorage`, `indexedDB`, cookies or memory, with a Shape and semantic. |
| `messageListeners` | `postMessage` handlers and their origin check (`strict`, `wildcard`, `none`, `unknown`). |
| `sinks` | DOM sinks (`innerHTML`, `eval`, `location`…; registry `sink-types`), their source and route. |
| `bundles` | Script URLs and hashes. |
| `calls` | The API Interfaces the client calls. |

## Interaction identity

Each Interaction has a signature, a canonical key that decides whether two requests are the same Interaction. Two Interactions on one Interface must not share a signature (`WASMS-L005`).

| Protocol | Signature |
| --- | --- |
| `rest` | Method, path template with parameter names erased (`/users/{}`), request content type, discriminator. |
| `graphql` | Path, operation type, operation name or document hash. |
| `soap` | Path, SOAPAction, `{namespace}operation`. |
| `document` | Method, path template, navigation kind. |
| `websocket` | Path, direction, message name, discriminator. |

Content types are normalised to lowercase `type/subtype` without parameters (`application/json; charset=utf-8` becomes `application/json`). For REST the content type is part of the signature only when the request has a body. A trailing slash is ignored.

`interactionSignature()` in `@wasms/core` implements these rules.

### Path-template inference

Importers turn concrete paths into templates. A path segment becomes a parameter when it is an integer, a UUID, a ULID, a hex string of 16 or more characters, an email address, or a token (20 or more characters mixing letters and digits, or a short prefix followed by digits such as `usr_1001`). The parameter is named after the preceding literal segment in singular form plus `Id`, so `/users/1001/orders/3f2b…` becomes `/users/{userId}/orders/{orderId}`. A variable segment with no literal segment before it is named `id`, with a number added on repeats. `inferPathTemplate()` implements this.
