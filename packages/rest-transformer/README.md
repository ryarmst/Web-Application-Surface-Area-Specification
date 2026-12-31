# `@wasms/rest-transformer`

> Nothing in this repository uses this package any more. The explorer's Composer builds its requests with [`@wasms/materialize`](../materialize/README.md), which also covers GraphQL, SOAP and discriminators.

Builds a structured and copyable raw HTTP/1.1 request from a WASMS 0.6 `rest` or `document` Interaction, a State, and an optional Observation.

**Safe by design:** It never sends network traffic, never runs Workflows, and never resolves secrets—any value it cannot resolve stays visible as a placeholder and is returned in `unresolved`.

## Usage

```ts
import { transformHttpRequest } from "@wasms/rest-transformer";

const { request, unresolved, diagnostics } = transformHttpRequest({
  targetScope,        // TargetScope providing baseUrl
  interaction,        // rest or document Interaction
  observation,        // optional: supplies Observation Inputs and Variables
  state,              // optional: supplies ambient headers/cookies (Authorization, …)
  principals,         // optional: resolves roleRelative Inputs via Principal.owns
  scope: {            // caller-supplied runtime values for expressions
    session: { accessToken: "<token>" },
  },
  values: {           // explicit overrides by parameter or Input name
    orderId: "<override>",
  },
});

console.log(request.raw);
```

- `request.raw` is a ready-to-paste HTTP/1.1 request.
- `unresolved` lists every missing expression, secret, computed/generated value, or required parameter.
- `diagnostics` lists non-blocking issues (unsupported protocol or content type, invalid `baseUrl`, unknown parameters).

*(The 0.5 export name `transformRestRequest` remains available as a deprecated alias.)*

## Value Resolution Order

Inputs are collected in order: **State `request.inputs`** → **Observation `inputs`** → **remaining representation `parameters`**. Each Input resolves using the first match:

1. Caller override in `values` (by `parameter` or `name`).
2. The Input's own value source:
   - `literal` — used verbatim, never interpolated.
   - `expression` — rendered against `scope` (`{$session.accessToken}`, `$secrets.<handle>`, …); missing expressions remain visible and are listed in `unresolved`.
   - `variable` — delegates to the named Observation Variable's value source.
   - `roleRelative` — looks up a concrete ID from `Principal.owns` (`self`, `other`, or `any`).
   - `computed`, `generated`, `external` — kept as placeholders and reported in `unresolved` for the caller/engine.
   - `fuzz` — marked as an insertion point (`§name§`) and reported in `unresolved`.
3. Fallback lookup in `shapeValues` by standalone `shapeRef`.
4. For `presence: "required"` parameters with no value: `${name}` placeholder plus an `unresolved` entry.

## Supported HTTP Serialization

- Path templates (`{param}`), query parameters (with repeated keys when `repeatable: true`), headers, and `Cookie` headers.
- JSON bodies assembled from JSON Pointer `bodyPath`s (or whole-body values).
- `application/x-www-form-urlencoded` and basic `multipart/form-data` bodies.
- Other content types emit an `unsupported-content-type` diagnostic and a best-effort body.
