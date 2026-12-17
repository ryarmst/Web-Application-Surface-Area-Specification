# ADR 0025: A portable Criterion grammar and shared test vectors

- Status: Accepted
- Date: 2026-12-17

## Context

Criteria decide what a response means: denied, unauthenticated, blocked, a Workflow step's success. Until now the four Criterion types were named but not defined: no comparison semantics for `simple`, no JSONPath dialect, no XPath version and no regex flavour. `@wasms/core` had no evaluator. A scanning engine written in Rust would have had to guess, and a difference between its evaluation and the explorer's would change scan results silently. The same risk applies to canonical JSON (used for evidence hashes), expression resolution and computed functions.

## Decision

- Each Criterion type has a defined grammar ([docs/criteria.md](../criteria.md)):
  - `simple`: a small boolean grammar over expressions and literals, with RFC 9535 comparison semantics and no type coercion.
  - `jsonpath`: an RFC 9535 singular query, optionally compared with one literal.
  - `xpath`: XPath 1.0, converted with `boolean()`.
  - `regex`: the subset that ECMAScript and Rust's `regex` crate share, with an optional leading `(?i)`.
- `@wasms/core` implements the grammar (`evaluateCriterion`), and the linter rejects Criteria outside it (`WASMS-L018`).
- Canonical JSON is RFC 8785. Expression resolution and every registered computed function have exact rules ([docs/expressions.md](../expressions.md)).
- Language-neutral test vectors in `test-vectors/` cover Criteria, expressions, computed functions, canonical JSON and evidence hashing. `@wasms/core` runs them in CI; other implementations should run the same files.

## Consequences

- Criteria that used constructs outside the subset become lint errors. All example Criteria already conform.
- Engines can implement Criteria natively instead of calling back into TypeScript, and the vectors show whether they agree.
- Adding a construct (for example JSONPath filters) means updating the grammar, the evaluator and the vectors together.
