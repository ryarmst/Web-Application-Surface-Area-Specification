# REST request transformer

Builds a concrete HTTP request from a WASMS 0.6 `rest` or `document` Interaction. It never sends traffic and never resolves secrets itself.

```ts
import { transformHttpRequest } from "@wasms/rest-transformer";

const { request, unresolved, diagnostics } = transformHttpRequest({
  targetScope,        // TargetScope with baseUrl
  interaction,        // rest or document Interaction
  observation,        // optional: supplies Inputs
  state,              // optional: supplies request inputs (Authorization…)
  principals,         // optional: for roleRelative values (Principal.owns)
  scope: { session: { accessToken: "<token>" } }, // values for expressions
  values: { orderId: "<override>" },              // overrides by parameter name
});
```

`request.raw` is a copyable HTTP/1.1 request. `unresolved` lists every value the caller still has to supply; the request keeps a visible placeholder for each.

## Resolution

For each Input, in order:

1. A caller value in `values`, by parameter or Input name.
2. The Input's value source:
   - `literal`: used as is, never interpolated;
   - `expression`: rendered against `scope` (`{$session.accessToken}`, `$secrets.<handle>`…); unresolved expressions stay in the request as written;
   - `variable`: the Observation Variable's own value source;
   - `roleRelative`: a value from `owns` of the acting Principal (`self`), another Principal (`other`) or any (`any`);
   - `computed`, `generated`, `external`: reported as unresolved for the engine or tester to supply;
   - `fuzz`: an insertion point, marked `§name§`.
3. A value in `shapeValues` for the Input's or parameter's Shape.
4. A `${name}` placeholder and a diagnostic if the parameter is required.

State request inputs come first, then Observation inputs, then parameters the Observation did not cover.

## Serialization

Path, query (repeated for `repeatable` array parameters), header and cookie parameters; JSON bodies built from JSON Pointer `bodyPath`s; URL-encoded and simple multipart bodies. Other content types produce a diagnostic and a best-effort body.

`transformRestRequest` is kept as an alias of `transformHttpRequest`.
