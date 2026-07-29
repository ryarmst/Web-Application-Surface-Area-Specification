# Ontology

This page summarizes the WASMS 0.5.0 object model.

## Application graph

An **Application** is the graph root. It references Target Scopes, Interfaces, Shapes, a Data Model, States, Roles, Principals, Workflows, Findings, and Technologies.

A **Target Scope** is a named reachable origin. `urlRegex` defines scope. `baseUrl` is used to build requests.

An **Interface** is one application surface at one Target Scope. `formType` names its protocol grammar, such as `rest`, `graphql`, or `websocket`.

An **Interaction** is one observed capability. It contains:

- a `formType`-specific wire representation
- optional preconditions
- Observations
- Finding references

`interfaceRef` is optional. When present, it links the Interaction back to its Interface.

## Behavior

An **Observation** records one behavioral variant:

- exactly one `stateRef`
- Inputs supplied to the Interaction
- Outputs returned by it
- Outcomes caused by it
- a request-level `disposition`

`disposition` is `allowed`, `denied`, `not-found`, `invalid`, `error`, or `other`.

An **Input** supplies a value. It either names a representation `parameter` or has a direct `shapeRef`. Its value comes from `value`, `from`, or a `${variable}` placeholder.

An **Output** records a returned value and requires a `shapeRef`.

An **Outcome** records an effect such as `create`, `read`, `update`, `delete`, `authenticate`, or `state-change`. It may name affected Entities, Shapes, and States.

A **Variable** declares how a `${name}` placeholder is resolved. Its provider is `fuzz`, `workflow`, `role-relative`, `generated`, or `external`. Every Variable has a `shapeRef`.

## State and authorization

A **State** is a complete request context. It may name active Roles, a concrete Principal, and ambient Inputs such as headers or cookies. States are referenced; they are never inherited or merged.

A **Role** is a flat authorization label.

A **Principal** is a concrete test identity. It can reference credentials and owned Entity instances. Ownership uses the Shape of the identifying value.

Reading Observation `stateRef` and `disposition` across Interactions produces an authorization matrix.

## Data

A **Shape** describes one value. A **Kind** is the JSON Schema selected by the Shape's `kind` URL. An **Encoding** names a transform around a wire value.

See [Shapes, Kinds, and Encodings](shapes.md).

A **Data Model** optionally groups business concepts.

An **Entity** groups Shapes as `{ name, shapeRef }` entries. Entities give business meaning to data but do not define transport payloads.

Wire values, Variables, Outputs, Entity properties, and ownership records join through the same `shapeRef`.

## Workflows

A **Workflow** is an ordered executable sequence of Interactions or nested Workflows. Steps bind inputs, evaluate success criteria, extract outputs, and branch with `end`, `goto`, or `retry`.

See [Workflows](workflows.md).

## Findings and Technologies

A **Finding** records observed behavior with provenance. It is not limited to vulnerability reports.

A **Technology** is a reusable library object for software used by an Application or Interface.
