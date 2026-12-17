# ADR 0010: Expressions and Input value sources

- Status: Accepted
- Date: 2026-12-17
- Review findings: F17, R1, Q9 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

0.5 mixed `${var}` placeholders, `{$…}` runtime expressions and literal values in one field, so an observed value containing `${` was misread, and variables were needed even for single-use values.

## Decision

- One **runtime expression grammar** ([docs/expressions.md](../expressions.md)). A string starting with `$` is a single expression; any other string is a template where `{$expr}` interpolates and `{{`/`}}` escape braces. Roots: `$inputs`, `$steps`, `$workflows`, `$principal`, `$secrets`, `$session`, `$vars`, `$response`, `$request`, `$statusCode`, `$url`, `$method`.
- Observed values go in **`literal`**, which is never interpolated.
- An Input carries exactly one **value source**: `literal`, `expression`, `computed`, `roleRelative`, `generated`, `fuzz`, `external` or `variable`. Observation Variables are only for one value shared by several Inputs. Observation `when` is removed.
- **`computed`** calls a function from a small standard set (`registry/computed-functions.json`) or an engine-declared `x-` function.
- Secret values are read with `$secrets.<handle>`; Principals hold only the handle.

## Consequences

- `WASMS-L010` reports invalid expressions; `WASMS-L011` reports literals recorded for secret Shapes.
