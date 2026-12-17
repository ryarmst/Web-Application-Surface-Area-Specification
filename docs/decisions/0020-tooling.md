# ADR 0020: Tooling

- Status: Accepted
- Date: 2026-12-17
- Review findings: F21–F25 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

The schemas alone do not give importers, editors or LLMs a consistent way to load, validate and query a model.

## Decision

- **`@wasms/core`** (TypeScript): types, ids, validator, graph index, linter, signatures, expressions, evidence, migration. **`@wasms/cli`** wraps it.
- Burp: offline HAR/Burp XML import first, then a Montoya extension.
- LLMs: an MCP server with query tools and validated write tools (provenance `source: llm`).
- Interop: OpenAPI import (marked documented) and export (lossy).
- The explorer grows into the editor, with an API server over the store.

## Consequences

- **Deviation:** the plan called for types generated from the schemas. 0.6 ships hand-written types (`packages/core/src/types.ts`) because generated types from these schemas were hard to read; tests validate the examples against the schemas to keep them aligned. Revisit if drift appears.
- Engines in other languages generate their own types from the schemas.
