# Authoring guide

This is a short workflow for creating a WASMS 0.5.0 graph.

## Build the graph

1. Create an Application with Reference arrays.
2. Add Target Scopes.
3. Add standalone Shapes and list them in `shapeRefs`.
4. Add optional Entities and a Data Model.
5. Add Roles, Principals, and complete States.
6. Add one Interface per protocol surface and Target Scope.
7. Add Interactions with `formType`, representation, and Observations.
8. Add Workflows for multi-step execution.
9. Add Findings and Technologies when useful.

## Shape checklist

- Standalone Shape has `id`, `description`, and `kind`.
- `kind` is the `$id` of a Kind schema.
- Container children use exactly one of `shapeRef` or inline `shape`.
- Secrets use `tracking: "secret"`.
- Values worth recording use `tracking: "essential"`.
- Encodings are listed from the wire inward.

## REST Interaction checklist

- `id`, `name`, `description`, and `formType`
- representation `method` and `path`
- one parameter for every path token
- `presence: "required"` on path parameters
- exactly one of `shapeRef` and inline `shape` on every parameter
- `requestContentType` when body parameters exist
- at least one Observation

## Variables

Declare a Variable when an Input value is not fixed:

```json
{
  "variables": [
    {
      "name": "victimUserId",
      "description": "User id owned by another customer.",
      "provider": "role-relative",
      "ownership": "other",
      "shapeRef": "acme:shop:shape:user-id"
    }
  ],
  "inputs": [
    {
      "name": "userId",
      "description": "Target user.",
      "parameter": "userId",
      "value": "${victimUserId}"
    }
  ]
}
```

Use `provider: "fuzz"` for an injection point, `generated` for fresh values, `external` for tester input, and `workflow` for values produced by an earlier Step.

## Validation

Validate each document against its schema. Validate each Shape against the schema named by `kind`. Then lint the complete graph for unresolved references and context-dependent rules.

See [Validation](validation.md).
