# ADR 0024: WASMS materialises engine-neutral request templates

- Status: Accepted
- Date: 2026-12-17. Amended 2026-12-31: `@wasms/rest-transformer` is removed.
- Extends: [ADR 0019](0019-testing-boundary.md)

## Context

ADR 0019 keeps testing and orchestration outside WASMS. A scanning engine still needs concrete requests, and building them from a graph is not trivial: values come from eight kinds of source, sessions come from Workflows, Shapes nest and carry wire encodings, and each protocol serialises differently. If every orchestrator did this itself, the rules would drift from the spec. If WASMS emitted an engine's job format, the spec would depend on one engine's design and change with it.

## Decision

- WASMS provides **materialisation** (`@wasms/materialize`, `wasms materialize`): one Interaction, with an optional Observation and State, becomes a request template in the versioned format `wasms-request-template/1` ([docs/materialization.md](../materialization.md)).
- A template holds the request with its base values and one slot per value. A slot gives a locator chain from the wire inward, where the base value came from, what must still be supplied at run time (expressions, session values, computed values that must follow insertion), whether the slot may be used for insertion, and the parameter's Shape kind, semantic and hints.
- Secrets are never resolved in a template.
- WASMS does not convert templates into an engine's job format, choose test cases, run Workflows or schedule work. Those stay with the orchestrator.
- Results come back as Observations and Findings with a `detection` block naming the tool, job, test case, parameter and payload ([docs/findings.md](../findings.md#write-back-from-scans)).

## Consequences

- An orchestrator can build jobs for any engine from the same templates, and a change to the spec's value rules is made once.
- The template format is a contract with other systems: a change that would break a reader needs a new format number.
- A single human-readable request (for Burp or curl) is written from a template with `toRawRequest` and `toCurl`. `@wasms/rest-transformer`, which did this for `rest` and `document` only, is removed, so that the value rules exist once.
