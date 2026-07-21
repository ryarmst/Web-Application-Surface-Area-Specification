# Validation and conventions

WASMS is a multi-file graph. JSON Schema validates one document at a time; it cannot check cross-document references or graph-level rules. This page defines (a) how to resolve `$ref`s when validating, (b) identifier conventions, and (c) the linter rules a WASMS graph is expected to satisfy. A `wasms lint` CLI is planned (see [TODO](../TODO.md)); until then these are authoring conventions.

## Resolving schemas for validation

Every schema declares an absolute `$id` under `https://wasms.dev/schemas/...` and uses **relative** `$ref`s. Per JSON Schema 2020-12, a relative `$ref` resolves against the current base URI — which is the `$id`, **not** the file's path on disk. Consequently:

- A validator that simply "loads a file and resolves refs against the filesystem" will fail. It must register every schema under its `https://wasms.dev/...` `$id`.
- Practical options:
  1. Load all files from `schemas/**` into the validator's schema store before validating (e.g. ajv `addSchema` for each), so `$id`-based resolution works; or
  2. Map the `https://wasms.dev/schemas/` prefix to the local `schemas/` directory in the resolver; or
  3. Bundle the schemas into a single document (`$ref` inlining) for distribution.

Pick one and keep it consistent. The forthcoming resolver/CLI will implement option 1 or 2.

## Identifier conventions

Identifiers match `schemas/meta/identifier.json`: two or more `:`-separated segments, each starting alphanumeric. Recommended shapes are in [identifiers.md](identifiers.md). Two conventions the linter relies on:

- **Field ids** embed the field in the final segment with a dot: `org:app:data:Entity.fieldName` (e.g. `acme:shop:data:Order.id`). The owning Entity id is the same string with the final `.fieldName` removed: `acme:shop:data:Order`. A field id therefore has exactly one `.` in its last `:`-segment, and its Entity must exist.
- **Containment is by convention, not enforced by ids.** An Interaction id need not be a prefix-extension of its Interface id, though following the recommended pattern makes graphs easier to read and lint.

## Linter rules

A graph is well-formed when all of the following hold. Severity is a suggested default.

### Referential integrity (error)

1. Every `*Ref` / `*Refs` identifier and every inline reference `id` resolves to an object of the expected kind somewhere in the graph.
2. `Observation.stateRef` / `stateRefs` resolve to a State available on the Interaction's Interface (inline `states` or `stateRefs`, including Application-level shared States pulled in by `stateRefs`).
3. `Precondition.statesAnyOf` / `statesAllOf` resolve to States available on the Interface.
4. `stateRef`, `producesState`, `clearsState`, `producesState` (precondition prior-interactions) all resolve to declared States.
5. `entityRef` resolves to an Entity; every `fieldRef` resolves to a Field, and its `Entity.` prefix matches an existing Entity id.
6. `valueSetRef` resolves to a Value Set.
7. `interactionRef` (in preconditions) resolves to an Interaction.
8. Reference `uri`, when present, points at a file whose object `id` equals the reference `id`.

### Form / representation (error)

9. Every `{token}` in a REST representation `path` has a parameter with `in: "path"` and the same `name`, and vice versa (no path parameter without a token).
10. Path parameters are `required: true`.
11. A representation's `formType` matches the Interface's Form `formType`.
12. `bodyPath` is only present on parameters with `in: "body"`.

### Interface / environment (error)

13. An Interface has exactly one `environmentRef`, and it resolves to an Environment defined on the Application.
14. Each referenced Target used for execution has a `baseUrl` (warning if absent: the graph is descriptive but not executable for that target).

### Data-flow and quality (warning)

15. Parameters, Inputs, and Outputs that carry business data have a `data` binding (`fieldRef` or `entityRef`).
16. Fields marked `identifier: true` are referenced by at least one binding with `role: identifier`.
17. An Observation has at least one of `inputs`, `outputs`, `outcomes`, or `disposition` (also enforced by schema).
18. Sensitive fields (`sensitive: true`) that appear in Outputs are flagged for review.

### Executability (warning)

19. For an Interaction to be executable, every `required` parameter must be satisfiable: bound to a Field with a known Value Set/example, carried by the referenced State, or supplied by a prior Interaction's output. Parameters whose values can only come from a prior step (e.g. a server-assigned `orderId`) are expected to remain unsatisfiable until Workflows exist — flag as `needs-workflow`, not as an error.

## What is intentionally not validated here

- Multi-step ordering, data hand-off between steps, and loop/branch logic — deferred to Workflows.
- Freshness/trust weighting of observations beyond the optional `provenance` block.
- Controlled vocabularies for Finding `name`/`state`; use the optional Finding `code` once a shared taxonomy exists.
