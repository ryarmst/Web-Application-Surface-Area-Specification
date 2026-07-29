# Overview

WASMS records the externally observable surface of a web application. It is structured enough for tools but written from test evidence rather than an intended contract.

## Principles

1. Keep documents small and link them by stable id.
2. Separate behavior from wire representation.
3. Use explicit States instead of inherited context.
4. Give every value a Shape.
5. Keep business Entities separate from transport payloads.
6. Record behavioral variants as Observations.
7. Compose multi-step execution with Workflows.

## Multi-file graph

A typical graph looks like:

```text
acme-shop/
  application.json
  targets/
  interfaces/
  interactions/
  shapes/
  data-model/
    data-model.json
    entities/
  states/
  roles/
  principals/
  workflows/
```

The Application contains Reference objects for shared documents. Observations remain nested inside their Interaction.

## Request construction

For REST, a tool combines:

- Target Scope `baseUrl`
- Interaction method, path, and parameters
- parameter Shapes
- the selected Observation
- ambient State Inputs
- caller, runtime, Shape, or Workflow values

Missing values remain explicit. A tool must not invent credentials or test data.

## Behavioral coverage

Several Observations may describe one Interaction. Each Observation records a State and disposition. Comparing these pairs gives authorization and behavior coverage across roles, principals, and input variants.
