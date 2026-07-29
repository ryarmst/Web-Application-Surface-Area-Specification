# Validation

WASMS validation has three layers.

## 1. Validate each document

All schemas use JSON Schema Draft 2020-12. Register every schema by its absolute `$id` before validating documents. Relative `$ref` values resolve against `$id`, not the local file path.

Ordinary documents validate against their object schema, such as `schemas/core/application.json`.

## 2. Validate Shapes by Kind

A Shape selects its schema through `kind`:

1. Read the Shape's `kind` URL.
2. Resolve it to a schema in `schemas/kinds/`.
3. Validate the Shape against that schema.
4. Repeat for each inline child Shape.

`shape-base.json` is shared support. It is not a valid Kind.

Standalone Shapes require `id`. Inline Shapes must not have one. These context rules require linting.

## 3. Lint the graph

JSON Schema cannot validate cross-document links. The complete rule list is in `schemas/linter-rules.txt`.

Important graph checks include:

- every Reference and bare `*Ref` resolves to the expected object
- every `shapeRef` resolves to a standalone Shape
- every `encodingRef` resolves under `registry/encodings/`
- an Input has `parameter` or `shapeRef`
- when an Input has both, its Shape matches the parameter's Shape
- REST path tokens and path parameters match
- REST path parameters use `presence: "required"`
- Interface and Interaction `formType` values match
- Observation Variables match `${name}` placeholders
- runtime expressions and Workflow bindings resolve
- Role, Principal, State, and ownership links resolve

Shape reference cycles are allowed. Report them so executors can apply a depth limit.

## Tracking

- Never store observed values for a Shape with `tracking: "secret"`.
- Warn when an inline Shape uses `tracking: "essential"` because it has no id for storage.
- `tracking` belongs on Shapes, not Entities.

## Executability

A required parameter is executable when a caller can obtain its value from an Input literal, Variable provider, runtime expression, State Input, Shape value, or Workflow binding.

Missing workflow-produced values are not schema errors. Report them as unresolved execution requirements.
