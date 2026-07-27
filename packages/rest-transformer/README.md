# REST request transformer

Proof-of-concept TypeScript transformer for WASMS REST Interactions.

The package is separate from the specification. It consumes objects modeled by the specification and returns:

- A structured HTTP request
- A copyable raw HTTP request
- Unresolved values that require user, workflow, data-store, or secret resolution
- Non-blocking transformation diagnostics

It never sends traffic or resolves secrets.

## Inputs

`transformRestRequest` combines:

1. `TargetScope.baseUrl` and protocol
2. The Interaction REST representation
3. State request-shaping Inputs
4. An optional Observation and its Inputs
5. Caller-provided values, runtime-expression values, and Data Model values

## Resolution policy

Value precedence is:

1. Caller `values` by parameter or Input name
2. Input literal `value`
3. Exact runtime-expression lookup in `runtimeValues`
4. Exact `data.fieldRef` lookup in `dataValues`
5. A visible placeholder plus an unresolved diagnostic

The transformer deliberately does not select an Observation, activate States, execute Workflows, or resolve `secretRef`. Those operations need policies outside the current JSON Schemas. Callers must select the State and Observation and provide resolved values.

## Supported REST serialization

- Path parameters
- Query parameters, including repeated values for arrays
- Headers and cookies
- JSON bodies using JSON Pointer `bodyPath`
- Form URL-encoded bodies
- Basic multipart bodies suitable for inspection

Unsupported content types produce a diagnostic and a best-effort body.
