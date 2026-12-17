# ADR 0019: Testing and orchestration live outside WASMS

- Status: Accepted
- Date: 2026-12-17
- Review findings: F13 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

Fuzzing, injection testing and end-to-end QA tests all need the model, but putting test cases and a check registry into the spec now would fix a design before the orchestrator exists.

## Decision

- Testing and scanning live **outside** WASMS.
- WASMS offers hooks: write-back of Observations and Findings with provenance naming the run, insertion hints, and **external test links** on Interactions and Workflows.
- A future **orchestrator** (not the scan engine) combines WASMS with an engine and writes results back. The engine stays simple: requests in, exchanges out.
- Whether TestCases and a check registry belong in the spec is decided with the orchestrator design.

## Consequences

- No test-case schema in 0.6.
