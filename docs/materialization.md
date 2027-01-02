# Materialization

A scan needs concrete requests, but a WASMS graph describes requests abstractly: parameters with Shapes, inputs with value sources, sessions established by Workflows. **Materialization** turns one Interaction, optionally with one of its Observations and a State, into a **request template**: the request as it would be sent with its base values, plus a **slot** for every value the spec describes. An orchestrator combines templates with test cases to build jobs for a scanning engine.

The template is engine-neutral. WASMS does not produce an engine's job format, schedule work, choose payloads or send traffic ([ADR 0024](decisions/0024-request-templates.md)). Materialization supports the `rest`, `document`, `graphql` and `soap` protocols over the `http` transport, and inbound Interactions only: a request that the application sends (`direction: "outbound"`) is never built.

```bash
node packages/cli/dist/cli.js materialize examples/simple-spa int_01M8QEDC0W000000000000000W obs_01M8QEDC1D000000000000001D
```

In TypeScript, call `materialize(graph, { interactionId, observationId?, stateId?, values?, scope? })` from `@wasms/materialize`. Without `stateId`, the Observation's State is used. Without `observationId`, the values are the parameters' defaults ([below](#requests-from-defaults)). `placeholder` changes how values that are not known yet are written.

`toRawRequest(template)` writes a template as a raw HTTP request and `toCurl(template)` as a curl command, both for a person to send. Values not known yet stay as placeholders, and `openSlots(template)` lists them. The raw request has no `Content-Length`, because filling in a placeholder changes it. The explorer's Composer is built on these functions. Both leave out a URL fragment, which is never sent, and write a line break in a header or the URL as a space, so that a value cannot start a header of its own.

---

## The Template

This is the template for "Customer B reads Alice's order" in the simple-spa example (the session check's description is left out):

```json
{
  "format": "wasms-request-template/1",
  "source": {
    "interactionRef": "int_01M8QEDC0W000000000000000W",
    "basis": "observation",
    "observationRef": "obs_01M8QEDC1D000000000000001D",
    "stateRef": "st_01M8QEDC0D000000000000000D",
    "targetScopeRef": "tgt_01M8QEDC020000000000000002",
    "protocol": "rest",
    "safety": "safe"
  },
  "request": {
    "method": "GET",
    "url": "https://api.acme-store.test/orders/3f2b8c1e-1d2a-4c5b-9e8f-0a1b2c3d4e5f",
    "headers": [{ "name": "Authorization", "value": "Bearer {$session.accessToken}" }]
  },
  "slots": [
    {
      "id": "Authorization",
      "parameter": "Authorization",
      "origin": "state",
      "locator": [{ "in": "header", "name": "Authorization" }],
      "value": { "kind": "session", "expression": "Bearer {$session.accessToken}", "needs": ["$session.accessToken"] },
      "insertable": false
    },
    {
      "id": "orderId",
      "parameter": "orderId",
      "origin": "observation",
      "locator": [{ "in": "path", "name": "orderId" }],
      "value": { "kind": "role-relative", "value": "3f2b8c1e-1d2a-4c5b-9e8f-0a1b2c3d4e5f" },
      "insertable": true,
      "presence": "required",
      "shapeRef": "shp_01M8QEDC0N000000000000000N",
      "kind": "uuid",
      "semantic": "identifier",
      "entityRef": "ent_01M8QEDC0H000000000000000H"
    }
  ],
  "session": {
    "stateRef": "st_01M8QEDC0D000000000000000D",
    "principalRef": "prn_01M8QEDC090000000000000009",
    "authSchemeRef": "auth_01M8QEDC050000000000000005",
    "authSchemeType": "bearer-token",
    "establishedBy": {
      "workflowRef": "wf_01M8QEDC110000000000000011",
      "bindings": [
        { "target": "username", "literal": "bob@acme-store.test" },
        { "target": "password", "expression": "$secrets.acme-store/customer-b" }
      ]
    },
    "expiresAfterSeconds": 3600,
    "identifiers": [{ "location": "header", "name": "Authorization", "valuePrefix": "Bearer ", "rotation": "on-login" }],
    "companionTokens": [],
    "sessionCheck": { "interactionRef": "int_01M8QEDC0T000000000000000T", "successCriteria": [{ "condition": "$statusCode == 200" }] },
    "unauthenticatedSignature": [{ "condition": "$statusCode == 401" }]
  },
  "diagnostics": []
}
```

| Property | Meaning |
| --- | --- |
| `format` | `wasms-request-template/1`. A change that would break a reader gets a new number. |
| `source` | What the template was built from, and the Interaction's `safety`. `basis` is `observation` when the values are those of an Observation, and `defaults` when no Observation was given. |
| `request` | Method, absolute URL, headers and body with every known base value filled in. A value not known yet appears as a placeholder: the expression text for expressions and session values, otherwise `${parameter}`. Placeholders are not percent-encoded. An expression of which `scope` resolves only a part appears with that part filled in. |
| `slots` | One entry per value (below). |
| `session` | What a runner needs to establish and keep the State's session: the establishing and refresh Workflows, session identifiers, companion tokens, `csrf` (how a request without the token is refused), the session check and the unauthenticated signatures ([Auth Schemes](auth-schemes.md)). |
| `diagnostics` | Problems found while building the template, such as a parameter that matches nothing. |

---

## Slots

| Property | Meaning |
| --- | --- |
| `id` | Unique within the template. Child slots are `<parent id>/<key>`. |
| `parameter` | The parameter or Input name as the spec writes it. A result that names this parameter can be traced back to the spec. |
| `origin` | `state` (from the State's request inputs), `observation` (from the Observation's inputs), `parameter` (declared on the Interaction but not given a value) or `child`. |
| `locator` | Where the value sits, as steps from the wire inward (below). |
| `value` | The base value and where it came from (below). |
| `insertable` | Whether a test may replace the value. False for State inputs, session values and parameters marked `doNotFuzz`. |
| `presence`, `shapeRef`, `kind`, `semantic`, `entityRef`, `hints` | Copied from the parameter and its Shape, so that test cases can be chosen by kind and meaning without reading the graph. |

### Locators

The first step finds the value in the HTTP message; each later step decodes what the previous step found.

| Step | Meaning |
| --- | --- |
| `{ "in": "path", "name" }` | The `{name}` segment of the path template. |
| `{ "in": "query" \| "header" \| "cookie", "name" }` | A query parameter, header or cookie. |
| `{ "in": "body" }` | The whole body. |
| `{ "decode": "json", "pointer" }` | Parse as JSON and select by JSON Pointer. |
| `{ "decode": "form" \| "multipart", "name" }` | A field of a URL-encoded or multipart form. |
| `{ "decode": "xml", "path" }` | An element (or `@attribute`) by `/`-separated element names, prefixes as written in the spec. |
| `{ "decode": "graphql-argument", "fieldPath", "argument", "valuePath"? }` | An inline argument in a GraphQL document ([Protocols](protocols.md)). |
| `{ "decode": "jwt-claim", "name" }` | A claim in a JWT's payload. |
| `{ "decode": "<encoding>" }` | One of the Shape's wire `encodings`, such as `base64` or `url-encode` ([Shapes](shapes.md)). |

A GraphQL variable whose Shape is base64-encoded is located like this:

```json
[{ "in": "body" }, { "decode": "json", "pointer": "/variables/id" }, { "decode": "base64" }]
```

To insert a payload, a runner follows the steps inward to the value, replaces it, and re-encodes outward. A runner that cannot follow a step should not use the slot.

A `repeatable` parameter in the query, a URL-encoded form or a multipart form has one slot. When its value is a list, the parameter is written once for each element.

Structured Shapes (JSON objects and arrays, forms, XML elements, JWT claims) are expanded into child slots, so each member can be tested on its own.

A `discriminator` ([Protocols](protocols.md)) fills the slot of its parameter when nothing else gives that a value. Without such a parameter it gets a slot of its own, with origin `parameter`. A body that is one value is left alone, and a `discriminator-not-applied` diagnostic says what it must hold. The body of a `document` without `requestContentType` is written as a form, and that of `rest` as JSON.

### Values

| `value.kind` | Meaning |
| --- | --- |
| `literal`, `supplied` | A known value: from the spec, or passed in `values`. |
| any kind with `fromDefault: true` | The value is the parameter's `default`, not one an Observation recorded. |
| `role-relative` | Chosen from `Principal.owns` according to `roleRelative.ownership`. When more than one value qualifies, `candidates` lists them all in graph order and `value` is the first, so a runner can try each. |
| `expression` | A template resolved at run time; `needs` lists its expressions. Expressions that could be resolved from `scope` are already filled in. |
| `session` | An expression in a session identifier or companion token, or any other input of the State that is made of `$session` values, such as a bearer token that the application also sends in a cookie. The runner fills it from the live session. |
| `computed` | A [computed function](expressions.md#computed-values-computed) the runner evaluates per request. `afterInsertion: true` means an argument reads `$request`, such as an HMAC over the body, so the value must be computed after any payload is inserted. |
| `generated`, `external`, `fuzz` | Generated at run time, supplied by a person, or an insertion point named in the spec. |
| `in-document` | Already written in the request, such as a GraphQL inline argument without a value of its own. An Input with a value replaces what the document says. |
| `missing` | No value is known. A required parameter appears as a placeholder. So does an input whose source leads nowhere, such as an undeclared variable or a `roleRelative` value that no Principal owns; `reason` says why. |

Secrets are never resolved during materialization: `$secrets.…` stays in `needs` for the runner to resolve at run time.

---

## Requests from Defaults

An Observation is the best source of a request: it records values that were sent and what came back. An Interaction without one can still describe a request. Each parameter can carry a `default`, a value that makes a normal, working request ([Protocols](protocols.md#parameters-shared-conventions), [ADR 0033](decisions/0033-parameter-defaults.md)):

```json
{
  "name": "orderId",
  "in": "path",
  "presence": "required",
  "shapeRef": "shp_01M8QEDC0N000000000000000N",
  "entityRef": "ent_01M8QEDC0H000000000000000H",
  "default": { "roleRelative": { "ownership": "self" } }
}
```

Call `materialize` without `observationId`, usually with a `stateId`:

```bash
node packages/cli/dist/cli.js materialize examples/simple-spa int_01M8QEDC0W000000000000000W --state st_01M8QEDC0D000000000000000D
```

- Method, path and content type come from the representation, as always.
- Each declared parameter is filled from its `default`. A `roleRelative` default is resolved for the State's Principal. An optional parameter without a default is left out.
- The State supplies its request inputs and the session, as always.
- `source.basis` is `defaults`, and each slot filled from a default has `value.fromDefault: true`.
- A required parameter without a default gets a placeholder and a `no-default` diagnostic that names it. A path parameter counts as required. A value passed in `values` counts as a value.

A default is not evidence. A template with `basis: "defaults"` is a request that is meant to work, and nothing recorded says that it does. A runner should send it once and check the answer before it uses that answer as a baseline. Slots from defaults are insertion points under the same rules as other slots.

With an `observationId` the defaults are not used. A parameter that the Observation does not supply stays without a value, because the Observation says what was sent.

`WASMS-L209` lists the Interactions for which no working request can be built, and `WASMS-L022` reports a literal default that does not fit its Shape ([Lint Rules](lint-rules.md)).

### Diagnostics

| `code` | Meaning |
| --- | --- |
| `unknown-id` | The Observation or State asked for is not there. |
| `missing-base-url` | The Target Scope has no `baseUrl`; the URL starts with `${baseUrl}`. |
| `unsupported-protocol` | The protocol has no renderer. |
| `unsupported-transport` | The protocol has a renderer, but not for this transport: GraphQL over WebSocket. No request is built. |
| `outbound` | The Interaction is a request that the application sends ([Protocols](protocols.md#direction-requests-the-application-sends)). No request is built and there are no slots. |
| `unsupported-content-type` | The body's content type has no encoder; the first body value is written as text. |
| `unknown-parameter` | An input matches no parameter and has no location of its own. |
| `unknown-location` | A parameter is sent `in` a location with an `x-` name. It is left out of the request and has no slot. |
| `no-default` | No Observation was given, and a required parameter has no `default`. |
| `discriminator-not-applied`, `graphql-argument-not-applied`, `persisted-query-without-hash`, `unknown-xml-prefix`, `depth-limit` | The request was built, with the limit the message describes. |

For `unsupported-protocol`, `unsupported-transport` and `outbound` there is no request. The template then has `sendable: false`, and its `request.url` is `about:invalid#not-materialised`, which no client can send. A tool must not send a template whose `sendable` is false.

---

## What Is Not Here

These belong to the orchestrator ([ADR 0019](decisions/0019-testing-boundary.md)):

- choosing test cases for slots by `kind`, `semantic` and `hints`, and respecting `safety`;
- running Workflows: a Workflow is a sequence of templates whose outputs feed later inputs through bindings;
- rate limits, scope checks and scheduling;
- converting a template into a specific engine's job format.

Results come back as Observations and Findings with `detection` set ([Findings](findings.md#write-back-from-scans)).

---

**Next:** [Validation](validation.md)
