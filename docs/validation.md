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
2. `Observation.stateRef` (required) resolves to a State available on the Interaction's Interface (inline `states` or `stateRefs`, including Application-level shared States pulled in by `stateRefs`). Every Observation names exactly one State.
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

### Interface / target scope (error)

13. An Interface has exactly one `targetScopeRef`, and it resolves to a Target Scope defined on the Application (`targetScopes` or `targetScopeRefs`).
14. The referenced Target Scope has a `baseUrl` (warning if absent: the graph is descriptive but not executable for that surface).

### Variables and placeholders (error)

15. Every `${name}` token appearing in an Input `value` references a Variable with that `name` declared on the same Observation.
16. Every declared Observation Variable is referenced by at least one `${name}` token in that Observation (warning: unused variable).
17. Variable `name`s are unique within an Observation.
18. A Variable with `provider: "workflow"` marks a value that only a prior step supplies; such an Interaction is `needs-workflow` for execution, not an error (see rule 24).

### Data-flow and quality (warning)

19. Parameters, Inputs, and Outputs that carry business data have a `data` binding (`fieldRef` or `entityRef`).
20. Fields marked `identifier: true` are referenced by at least one binding with `role: identifier`.
21. An Observation has at least one of `inputs`, `outputs`, `outcomes`, or `disposition` (also enforced by schema).
22. Sensitive fields (`sensitive: true`) that appear in Outputs are flagged for review.
23. An Input has at most one value source (`value` or `from`, not both); its `bodyPath` is only present with `location: "body"`; a State request-shaping Input has a `location` (typically `header` or `cookie`) and a value source or `data` binding.

### Executability (warning)

24. For an Interaction to be executable, every `required` parameter must be satisfiable: a literal `value`, a `${name}` placeholder whose Variable provider is resolvable now (`fuzz`, `generated`, `external`, `role-relative`), a binding to a Field with a known Value Set/example, or a value carried by the referenced State. Parameters that depend on a prior step (a `workflow` Variable, or a server-assigned id) remain unsatisfiable until Workflows exist — flag as `needs-workflow`, not as an error.

### Roles and Principals (error)

25. Every `roleRefs` entry (on States and Principals) resolves to a Role defined on the Application.
26. Every `principalRef` (on States) resolves to a Principal; a State's `principalRef` Role(s) are consistent with its `roleRefs` when both are present.
27. Each Principal `owns` entry's `entityRef` resolves to an Entity, and any `fieldRef` resolves to a Field of that Entity.
28. A `role-relative` Variable with `ownership: "other"` used in an Observation whose State has a `principalRef` implies at least one other Principal of the same Role owns a matching Entity (warning if none is modelled — the IDOR setup is unsatisfiable).

### Workflows (error)

29. Each Step has exactly one of `interactionRef` / `workflowRef`, and it resolves to an Interaction / Workflow.
30. `observationRef`, when present, resolves to an Observation of the Step's target Interaction.
31. Step `stepId`s are unique within a Workflow; every `goto`/`retry` Action `stepId` resolves to a step in the same Workflow, and every Action `workflowRef` resolves to a Workflow.
32. Every runtime expression resolves: `$inputs.<name>` names a declared Workflow input; `$steps.<stepId>.…` names an earlier step (no forward or self references) and, for `.outputs.<name>`, a name that step declares; `$workflows.<id>.outputs.<name>` resolves.
33. Each Step binding has exactly one of `from` / `value`; its `target` names a parameter, `${variable}`, or `bodyPath` of the target Interaction.
34. A Criterion of type `regex` / `jsonpath` / `xpath` has a `context` (also enforced by schema).
35. Every `${name}` Variable of the target Interaction with `provider: workflow` is bound by the Step (warning: unresolved workflow variable).
36. `dependsOn` and nested `workflowRef` steps do not form a cycle.

## What is intentionally not validated here

- Multi-step ordering, data hand-off between steps, and loop/branch logic — deferred to Workflows.
- Freshness/trust weighting of observations beyond the optional `provenance` block.
- Controlled vocabularies for Finding `name`/`state`; use the optional Finding `code` once a shared taxonomy exists.
