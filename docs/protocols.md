# Protocols & Interactions

Every web application exposes one or more **Interfaces** (for example, a REST API, a GraphQL endpoint, and an HTML storefront). Each Interface declares one `protocol`, and each **Interaction** on that Interface repeats the same `protocol` (`WASMS-L004`) and fills in a protocol-specific `representation`.

| `protocol` | What it models | Representation schema |
| --- | --- | --- |
| `rest` | HTTP APIs, including RPC-style endpoints | `protocols/rest.json` |
| `graphql` | GraphQL operations over HTTP or WebSocket | `protocols/graphql.json` |
| `soap` | SOAP 1.1 and 1.2 web services | `protocols/soap.json` |
| `websocket` | Individual WebSocket message types | `protocols/websocket.json` |
| `document` | Browser HTML navigations, redirects, form posts, callbacks | `protocols/document.json` |
| `x-…` | Custom or proprietary protocols (representation unchecked) | *(none)* |

The named protocols are the entries of [`registry/protocols.json`](../registry/protocols.json) ([Adding a Protocol](#adding-a-protocol-to-the-specification)).

### Transport and style

A protocol name stands for two things: the **style** of the API and the **transport** its messages travel on ([ADR 0036](decisions/0036-transport-style-direction.md)). The registry entry gives both, and the transports an Interface of the protocol can use:

| `protocol` | `style` | Default `transport` | Allowed `transports` |
| --- | --- | --- | --- |
| `rest` | `rest` | `http` | `http` |
| `graphql` | `graphql` | `http` | `http`, `websocket` |
| `soap` | `soap` | `http` | `http` |
| `document` | `document` | `http` | `http` |
| `websocket` | `messages` | `websocket` | `websocket` |

An Interface names its transport only when it is not the default:

```json
{ "protocol": "graphql", "transport": "websocket" }
```

`WASMS-L024` reports a transport that the protocol does not allow. The transports are the terms of [`registry/transports.json`](../registry/transports.json) or an `x-` name, and the styles those of [`registry/protocol-styles.json`](../registry/protocol-styles.json). A GraphQL representation can also set `transport` for one operation, and that wins over the Interface. `transportOf(interaction, interface)` in `@wasms/core` gives the result. Requests are rendered over `http` only ([Materialization](materialization.md)).

An Interface may also hold free-form protocol settings in `protocolConfig` (for example, a WSDL/OpenAPI URL or `"introspection": false`).

---

## Properties Shared by Every Interaction

Regardless of protocol, every Interaction supports:

| Property | Purpose |
| --- | --- |
| `representation` | Protocol-specific wire definition (method, path, operation, parameters). |
| `observations` | Recorded behavioral variants per actor ([Observations](observations.md)). |
| `direction` | `inbound` (default) or `outbound`: who sends the request ([below](#direction-requests-the-application-sends)). |
| `triggeredBy` | For an outbound Interaction: the inbound Interactions that cause it. |
| `operation` | What it does: `{ action, entityRef?, scope? }` ([below](#operation)). |
| `safety` | Scanner guardrail: `safe`, `state-changing`, `destructive`, or `external-side-effect`. Non-GET/HEAD/OPTIONS Interactions without `safety` trigger `WASMS-L204`. |
| `doNotFuzz` | When `true`, automated tools must never send mutated payloads here. |
| `intendedAccess` | Who should be able to use it: rules of `{ who, access, objects?, basis?, note?, provenance? }` ([Roles & Principals](roles-and-principals.md#intended-access)). |
| `preconditions` | What must hold first: `statesAnyOf`, `statesAllOf`, `rolesAnyOf`, `contextsAllOf`, `priorInteractions`, `priorWorkflows`, `otherRequirements`. |
| `externalTests` | Links to external QA/E2E or scanner tests: `{ system, id, url?, description? }`. |
| `group`, `tags` | Human navigation: feature area (e.g. `"Orders"`) and labels. |

### Operation

`operation` says what an Interaction is for, so that a test can be chosen by meaning and not by method ([ADR 0035](decisions/0035-operations.md)):

```json
"operation": { "action": "read", "entityRef": "ent_01M8QEDC0H000000000000000H", "scope": "instance" }
```

| Member | Meaning |
| --- | --- |
| `action` | Required. One of `create`, `read`, `update`, `delete`, `search`, `side-effect`, `authenticate`, `deauthenticate`, `authorize`, `state-change`, `other`: the list of an outcome's `effect` (`schemas/primitives/effect.json`). |
| `entityRef` | The Entity it acts on ([Data Model](data-model.md)). |
| `scope` | `instance`: one object, which a parameter identifies. `collection`: the set of objects, as in a list, a search or a create. |

It is your statement of purpose. The `outcomes` of Observations are the evidence of what happened ([Observations](observations.md)). `WASMS-L110` reports an action that contradicts `safety`, and `WASMS-L210` an Interaction whose allowed Observations never show the stated action. The importers write an `operation` only for a `rest` Interaction whose path ends in, or leads to, a path parameter that has an `entityRef`, and never replace one ([`@wasms/import`](../packages/import/README.md#what-an-import-produces)).

### Direction: requests the application sends

Most Interactions are **inbound**: a client sends the request to the application. An application also sends requests: a webhook delivery, a callback after a payment, a fetch of a URL that a user supplied. Model each as an Interaction with `"direction": "outbound"` ([ADR 0036](decisions/0036-transport-style-direction.md)):

```json
{
  "id": "int_01M8T0T3100000000000000010",
  "interfaceRef": "ifc_01M8T0T30Z000000000000000Z",
  "name": "Book added webhook",
  "protocol": "rest",
  "representation": { "method": "POST", "path": "/books", "requestContentType": "application/json", "parameters": [] },
  "direction": "outbound",
  "triggeredBy": ["int_01M8T0T30G000000000000000G"]
}
```

- The `representation` describes the request that the application sends: method, path, headers such as a signature, and the body.
- `interfaceRef` names an Interface of the **receiving side**. Its Target Scope is the receiver. When a user or a tester chooses the address, the Target Scope is a placeholder named by its role ("Webhook receiver"), and a tool that listens for the request puts its own address there ([Target Scopes](engagements.md#addresses-and-scope-rules)). An Interface holds Interactions of one direction (`WASMS-L023`).
- `triggeredBy` lists the inbound Interactions that make the application send it.
- An Observation of the causing Interaction can name it in an outcome: `{ "effect": "side-effect", "outboundRef": "int_…" }` ([Observations](observations.md)).
- An Observation of the outbound Interaction records a delivery that was seen, for example on a listener. Its `stateRef` is the State whose request caused it.

No tool sends an outbound Interaction. `materialize` answers with the diagnostic `outbound`, `render_request` refuses, and `WASMS-L211` reports a Workflow step or session check that names one. Its signature starts with `outbound `, so captured requests to the application never match it.

`direction` is not the `direction` of a WebSocket representation, which says which end of an open connection sends a message.

---

## Parameters (Shared Conventions)

`rest`, `document`, `soap` and `websocket` representations declare `parameters`; `graphql` declares `variables`, `arguments` and `headers`. All of them take `presence`, a Shape, `default`, `semantic`, `hints` and `description`. Here is a typical HTTP parameter:

```json
{
  "name": "orderId",
  "in": "path",
  "presence": "required",
  "shapeRef": "shp_01M8QEDC0N000000000000000N",
  "entityRef": "ent_01M8QEDC0H000000000000000H",
  "hints": {
    "reflected": false,
    "injectable": true
  }
}
```

- **`in`**: `path`, `query`, `header`, `cookie`, or `body`. Another location takes an `x-` name, such as `x-trailer`; tools keep such a parameter and do not send it (`WASMS-L212`, [ADR 0037](decisions/0037-open-lists.md)). Body parameters use `bodyPath`—a JSON Pointer (`/items/0/sku`) for JSON bodies, or a field/part name for URL-encoded or multipart forms.
- **`presence`**: `required`, `optional`, `nullable`, `empty-allowed`, or `valueless`.
- **Shape**: provide **exactly one** of `shapeRef` (standalone Shape) or `shape` (inline Shape).
- **`hints`**: scanner insertion-point hints—`reflected`, `injectable`, `doNotFuzz`, `sinks`, and `notes`.
- **`default`**: a value that makes a normal, working request, used when no Observation supplies the parameter. Exactly one of `literal`, `expression`, `computed`, `roleRelative` or `generated`, as in an Input ([Observations](observations.md)). It is not evidence: `"default": { "roleRelative": { "ownership": "self" } }` says "send an order of the acting user", not that any State was allowed. See [Requests from Defaults](materialization.md#requests-from-defaults).
- **Optional metadata**: `semantic`, `entityRef`, `repeatable`, `description`.

---

## Protocol Representations

### 1. REST (`protocol: "rest"`)

```json
{
  "method": "POST",
  "path": "/auth/login",
  "requestContentType": "application/json",
  "parameters": [
    {
      "name": "username",
      "in": "body",
      "bodyPath": "/username",
      "shapeRef": "shp_01M8QEDC0J000000000000000J"
    },
    {
      "name": "password",
      "in": "body",
      "bodyPath": "/password",
      "shapeRef": "shp_01M8QEDC0K000000000000000K"
    }
  ]
}
```

- Every `{token}` in `path` must match an `in: "path"` parameter, and vice versa (`WASMS-L006`).
- Any representation with an `in: "body"` parameter must declare `requestContentType`.
- Use `operationId` to preserve an OpenAPI operation identifier if imported from docs.
- **Methods:** `method` is any HTTP method in upper case. `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`, `TRACE` and `CONNECT` are the common ones, and `PROPFIND`, `QUERY`, `PURGE` or a method of the application's own are valid too. A method other than `GET`, `HEAD` and `OPTIONS` needs a `safety` level (`WASMS-L204`) and counts as state-changing without one.
- **RPC-over-HTTP endpoints:** When multiple distinct operations share the same method, path, and content type (such as `POST /api.php?action=deleteUser` or `X-Amz-Target` or OAuth `grant_type`), add a `discriminator`:
  ```json
  {
    "method": "POST",
    "path": "/oauth2/token",
    "requestContentType": "application/x-www-form-urlencoded",
    "discriminator": {
      "in": "body",
      "nameOrPath": "grant_type",
      "value": "authorization_code"
    }
  }
  ```
- A JSON-RPC API sends every call to one address. Model each method as an Interaction with the discriminator `{ "in": "body", "nameOrPath": "/method", "value": "user.get" }`.

### 2. GraphQL (`protocol: "graphql"`)

```json
{
  "path": "/graphql",
  "method": "POST",
  "operationType": "mutation",
  "operationName": "AddBook",
  "document": "mutation AddBook($input: BookInput!) { addBook(input: $input) { id } }",
  "variables": [
    {
      "name": "input",
      "presence": "required",
      "shape": {
        "kind": "json-object",
        "properties": []
      }
    }
  ]
}
```

- `operationType` is `query`, `mutation`, or `subscription`.
- `variables` are the operation's declared variables. `name` is the variable name; `path` is an optional JSON Pointer inside the `variables` object when the parameter is one member of a larger input.
- `arguments` are values written inline in the document rather than passed as variables, such as `first: 5` in `books(first: 5)`. Each is a parameter like a variable, so it can carry a Shape, `semantic`, `entityRef` and `hints`, and Observation inputs can name it:
  ```json
  "arguments": [
    { "name": "pageSize", "fieldPath": "author.books", "argument": "first", "shape": { "kind": "integer" } },
    { "name": "genre", "fieldPath": "author.books", "argument": "filter", "valuePath": "/genre", "shape": { "kind": "string" } }
  ]
  ```
  `fieldPath` is the dotted path of response field names (or aliases) from the operation root to the field that takes the argument, `argument` is the argument's name, and `valuePath` is a JSON Pointer into an input-object or list literal when the parameter is one member of it. Argument and variable names share one namespace on the Interaction.
- Every operation needs either `operationName` or—for unnamed and persisted queries—`documentHash` (`sha256:<hex>`). Set `persistedQuery: true` for Automatic Persisted Queries (APQ).
- `documentHash` is the hash that the client sends when it uses persisted queries. For any other unnamed operation it is the sha256 of the document after normalisation, so that the same operation with other values or another layout has the same hash: comments removed, one layout, and inline argument values blanked (`graphqlDocumentHash()` in `@wasms/core`).
- `transport` defaults to `http` (or `websocket` for subscriptions).
- Some clients send several operations in one request, as a JSON array, and get an array of answers back (a batch). Each operation is an Interaction of its own, as if it was sent alone, and the exchange is evidence for all of them. A signature is compared with the answer to that operation (`entriesOf()` in `@wasms/core`). When the server answers the whole batch once, such as with a refusal, that is the answer to every operation. Requests made from the model send one operation at a time. The model does not say that the server takes batches.
- Because GraphQL APIs frequently return errors inside HTTP `200` responses, denied signatures typically inspect the JSON body (see [`examples/graphql-api`](../examples/graphql-api)):
  ```json
  {
    "context": "$response.body",
    "condition": "$.errors[0].extensions.code == 'FORBIDDEN'",
    "type": "jsonpath"
  }
  ```

### 3. SOAP (`protocol: "soap"`)

```json
{
  "path": "/ws/BillingService",
  "soapVersion": "1.1",
  "soapAction": "urn:acme:billing:v2#GetInvoice",
  "operation": "GetInvoice",
  "namespace": "urn:acme:billing:v2",
  "style": "document",
  "parameters": [
    {
      "name": "invoiceNumber",
      "in": "soap-body",
      "elementPath": "invoiceNumber",
      "shapeRef": "shp_01M8WK6T090000000000000009"
    }
  ]
}
```

- SOAP parameters use `in`: `soap-body`, `soap-header`, or `http-header`, located by `elementPath` (slash-separated local element names under the operation or header block). An Input that names a SOAP parameter inherits its location; an Input that gives its own `location` writes an HTTP header as `header` and an envelope header as `soap-header`, as for every protocol.
- Child elements are in the operation's `namespace`. Set `elementForm: "unqualified"` when the service expects them without a namespace, as a WSDL schema with `elementFormDefault="unqualified"` does. For elements in other namespaces, declare prefixes in `namespaces` and use them in `elementPath`: `"namespaces": { "o": "urn:other" }` with `"elementPath": "o:trace"`. The prefixes `wsse`, `wsu`, `ds` and `xsi` need no declaration.
- An `elementPath` step that starts with `@` is an attribute: `line/@currency`.
- An element that can occur more than once is one parameter with `repeatable: true`, and its value is a list. The value of an element with parts of its own is an object: attributes under `"@name"`, text under `"#text"`, and children under their names. `null` is an element with `xsi:nil="true"`.
  ```json
  { "parameter": "line", "literal": [{ "@currency": "EUR", "account": "100", "amount": "5" }] }
  ```
- Record the WSDL URL in `wsdl` when known. See [`examples/soap-service`](../examples/soap-service).

### 4. WebSocket (`protocol: "websocket"`)

Each WebSocket Interaction models **one message type** with `path`, `direction` (`client-to-server`, `server-to-client`, or `bidirectional`), `messageName`, optional `subprotocol`, `contentType`, `discriminator` (`{ bodyPath, value }`), and `parameters`.

Traffic imports make them from the messages in a HAR file ([packages/import](../packages/import/README.md#what-an-import-produces)). An answer to a client message goes into `response.body` of its Observation. `$response.body` in the signature means that answer.

### 5. Document / Browser Surface (`protocol: "document"`)

The `document` protocol models browser-level HTML traffic: page loads, redirects, HTML form posts, and OAuth callbacks.

```json
{
  "method": "GET",
  "path": "/oauth2/authorize",
  "navigationKind": "redirect",
  "parameters": [
    {
      "name": "redirect_uri",
      "in": "query",
      "shape": {
        "kind": "string",
        "semantic": "url"
      }
    }
  ]
}
```

- `navigationKind` is `page`, `redirect`, `form-post`, or `callback`.
- `route` records the client-side SPA route when it differs from the server `path`.
- **Forms and links that ask for another method:** an HTML form can only send `GET` and `POST`. Frameworks such as Rails and Laravel therefore read the method from a field `_method`, and a link such as `<a data-method="delete" href="/issues/5">` is turned into such a form by a script. Editing and deleting are then both `POST /issues/{id}`. No Interface type of its own is needed: `method` stays what is sent, and a `discriminator`, as for `rest`, keeps the two apart:
  ```json
  {
    "method": "POST",
    "path": "/issues/{issueId}",
    "navigationKind": "form-post",
    "requestContentType": "application/x-www-form-urlencoded",
    "discriminator": { "in": "body", "nameOrPath": "_method", "value": "delete" }
  }
  ```
  Set `safety` by what the request does, here `destructive`. The same goes for applications with one address for everything, such as `POST /index.php?action=save`.

A `document` **Interface** may also carry a **`client` block** summarizing client-side attack surface:

| Property | What it records |
| --- | --- |
| `framework` | Frontend framework (e.g., `react`, `angular`, `server-rendered`). |
| `contentSecurityPolicy` | Observed `Content-Security-Policy` header. |
| `routes` | Client-side routes and the States required to view them. |
| `storage` | Keys stored in `localStorage`, `sessionStorage`, `indexedDB`, cookies, or memory, with their Shape and `semantic`. |
| `messageListeners` | `postMessage` listeners and their origin check (`strict`, `wildcard`, `none`, `unknown`). |
| `sinks` | DOM sinks (`innerHTML`, `eval`, `location`…; `registry/sink-types.json`), source, and route. |
| `bundles` | JavaScript bundle URLs and hashes. |
| `calls` | References to the API Interfaces those bundles call. |

---

## Interaction Identity (Deduplication Signatures)

When importing proxy history or merging models, tools need a deterministic rule for deciding whether two requests belong to the **same Interaction**. WASMS defines a canonical **signature** per protocol; two Interactions on the same Interface with the same signature are a lint error (`WASMS-L005`):

| Protocol | Canonical signature components |
| --- | --- |
| `rest` | Method + normalized path template (`/users/{}`) + request content type *(body requests only: a body parameter is modelled, or `requestContentType` is set on a method other than GET, HEAD, OPTIONS, or TRACE)* + optional `discriminator` |
| `graphql` | Path + `operationType` + (`operationName` or `documentHash`) |
| `soap` | Path + `soapAction` + `{namespace}operation` |
| `document` | Method + normalized path template + `navigationKind` + optional `discriminator` |
| `websocket` | Path + `direction` + `messageName` + optional `discriminator` |
| `x-…` | The members named by `representation.signature`, or the whole representation ([Custom Protocols](#signature-of-a-custom-protocol)) |

Normalization rules:
- Path parameter names are erased (`/users/{id}` and `/users/{userId}` have the same signature), and trailing slashes are ignored.
- Media types are lowercased with parameters stripped (`Application/JSON; charset=utf-8` → `application/json`).

A signature is the protocol name and then its parts, joined with one space. For an Interaction with `direction: "outbound"`, `outbound ` comes first; the transport is not part of a signature. A part without a value is empty; an optional part is left out. [`registry/protocols.json`](../registry/protocols.json) lists the parts of each protocol, and [`test-vectors/signatures.json`](../test-vectors/signatures.json) has cases for each. Implemented in `@wasms/core` as `interactionSignature()`.

### Path-Template Inference (For Importers)

When turning raw URLs into templates, `inferPathTemplate()` turns a path segment into a `{parameter}` if it looks like an integer, UUID, ULID, 16+ char hex string, email address, or ID-like token (20+ mixed alphanumeric characters, or a short prefix separated by `_` or `-` from digits, such as `usr_1001` or `ord-42`, or from six or more letters and digits that include a digit, such as `ord_7c1f00a1`—so words like `v10` or `sha256` stay literal). Parameter names are derived from the preceding literal segment in singular form + `Id`:

```text
/users/1001/orders/3f2b8c1e-1d2a-4c5b-9e8f-0a1b2c3d4e5f
  →  /users/{userId}/orders/{orderId}
```

One path cannot show that a word names a thing, as in `/projects/shop/issues`. A caller that knows passes the indexes of such segments. `@wasms/import` finds them by comparing the paths of a Target Scope ([README](../packages/import/README.md#what-an-import-produces)).

---

## Custom Protocols (`x-…`)

A protocol that WASMS has no name for is modelled with a name that starts with `x-`, such as `x-grpc`. The schemas accept any `representation` for it, so the model records that the surface exists, who can use it and what was observed. The tools do less with it than with a named protocol:

| Tool | With an `x-` protocol |
| --- | --- |
| `wasms validate` | Passes. The `representation` is not checked. |
| `wasms lint` | Works. References, State coverage and duplicate signatures (`WASMS-L005`) are checked. Parameters are read from `representation.parameters`, so an Observation input that names a parameter kept elsewhere is reported (`WASMS-L007`). The names in `representation.signature` must be members of the representation (`WASMS-L021`). |
| `wasms matrix`, `wasms analyze` | Work. The rules that read an HTTP method apply only if the representation has a `method`. |
| Signature | The members that `representation.signature` names. Without it, the whole `representation`. |
| `wasms materialize`, `render_request`, Composer | No request. `materialize` reports the diagnostic `unsupported-protocol`; a consumer must not send the template's placeholder request. |
| `wasms import`, `wasms export openapi` | Never create or match an `x-` Interaction; the export leaves it out and says so. |
| `wasms mcp` | `propose_changes` writes an `x-` Interface or Interaction as any other. A `no-fit` decision of `map_traffic` takes an `x-` name as the closest protocol. |
| Explorer | Creates an Interface with a custom name (**Protocol**: *Custom (x-…)*, then the name), and shows and edits the `representation` as JSON. |

Keep a `parameters` list in the representation, in the form of the [shared conventions](#parameters-shared-conventions), so that lint and the analysis can read it.

### Signature of a Custom Protocol

Give the representation a `signature` member: a list of the names of the members that tell one Interaction from another on the same Interface.

```json
{
  "protocol": "x-grpc",
  "representation": {
    "service": "shop.Orders",
    "method": "Get",
    "timeoutSeconds": 5,
    "parameters": [{ "name": "orderId", "shape": { "kind": "string" } }],
    "signature": ["service", "method"]
  }
}
```

The signature is the protocol name, a space, and the named members as one JSON object with sorted keys and no spaces:

```text
x-grpc {"method":"Get","service":"shop.Orders"}
```

- An edit to another member, here `timeoutSeconds` or `parameters`, keeps the signature. The order of the names does not matter.
- A named member can hold any JSON value. A name without a member is left out, and `WASMS-L021` reports it.
- Without `signature`, or when it is not a list of names with at least one entry, the signature is the whole `representation`. Any edit then changes it, and two Interactions are never reported as duplicates unless they are equal.
- `signature` is read only for `x-` protocols. The schemas of the named protocols do not accept it.

## Adding a Protocol to the Specification

The protocol list is part of the specification: a new name needs a release. The list is data, [`registry/protocols.json`](../registry/protocols.json) ([ADR 0032](decisions/0032-protocol-registry.md)). One entry gives, for one protocol:

| Member | What it says | What is made from it |
| --- | --- | --- |
| `name`, `title`, `description` | The value of `protocol`, and what it models | The enum in `schemas/protocols/protocol.json`, the `Protocol` type and the `PROTOCOLS` list in `@wasms/core`, the protocol choices of the explorer and of `wasms mcp` |
| `schema` | The schema of the representation | The branch of `schemas/core/interaction.json` that checks `representation` |
| `style`, `transport`, `transports` | The API style, the default transport, and the transports an Interface can name ([above](#transport-and-style)) | `transportOf()`, `effectiveMethod()`, `WASMS-L024`, and whether a request is rendered |
| `signature` | The parts of the signature, in order: a member (`field`), the first present of several (`firstOf`), or a named `rule` | `interactionSignature()` |
| `parameters` | The members that hold parameter lists, and the locations (`in`) of each | Where lint, the analysis and the explorer's data flow find parameters |
| `operationLabel` | The verb and the target of the short label, such as `GET /orders` | `operationOf()`, which the tables of the explorer and `wasms mcp` use |
| `sendable` | Whether a request is rendered | Whether `render_request` and the Composer offer the Interaction |

A protocol whose requests are not rendered and not imported needs three things:

1. A schema `schemas/protocols/<name>.json` for the representation.
2. An entry in `registry/protocols.json`. Then `npm run generate`, and commit the generated files.
3. An example under `examples/`, and rows in the tables on this page.

Some parts of a signature are rules that every implementation writes as code. The entry names them, and `schemas/registry/protocols.json` lists the names:

| Rule | What it does |
| --- | --- |
| `uppercase` | The member's value in upper case. |
| `path-template` | The member's value as a normalized path template (see above). |
| `rest-content-type` | The normalized request content type, only for a request with a body. |
| `http-discriminator` | `in:nameOrPath=value` of a complete `discriminator`; otherwise no part. |
| `websocket-discriminator` | `bodyPath=value` of a complete `discriminator`; otherwise no part. |
| `soap-qualified-operation` | `{namespace}operation`. |

A new rule needs its name in that schema and a function in `packages/core/src/signature.ts`; the build fails until the function exists. It also needs cases in [`test-vectors/signatures.json`](../test-vectors/signatures.json).

Code is still needed where a protocol behaves in its own way:

- **`@wasms/core`:** a representation type (`types.ts`), for typed access only. The default method of a request over `http` when it is not `representation.method` (`graph.ts`, `effectiveMethod`). The location of a parameter without `in`, and what counts as state-changing (`analysis.ts`). Reading parameter values from a captured request (`inputs.ts`) and recognising a captured exchange (`capture.ts`).
- **`@wasms/materialize`**, for a sendable protocol: a renderer in `index.ts`, and the mapping from a request back to parameters in `mapping.ts`.
- **`@wasms/import`**, to import traffic: recognition of operations (`operations.ts`) and the plan that creates Interactions (`plan.ts`).
- **`@wasms/mcp`:** an example change in `templates.ts`.
- **Explorer:** form fields other than the JSON editor (`editors/ObjectForm.tsx`), the first representation of a new Interaction (`dialogs/dialogs.tsx`), the Composer (`views/composer/compose.ts`), the parameter action (`actions/actions.ts`) and the capture matcher (`capture/match.ts`).
- **Documents:** test vectors if the rendering has rules of its own, and a decision record.

A protocol that only needs a different body format is often better modelled with an existing protocol and a `discriminator`, as JSON-RPC is under `rest`.

---

**Next:** [Observations](observations.md) — recording how an Interaction behaves for different States and inputs.
