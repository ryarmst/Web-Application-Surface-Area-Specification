# ADR 0002: Storage and interchange format

- Status: Accepted
- Date: 2026-12-17
- Review findings: F8 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

0.5 treated a folder of hand-edited JSON files as the model. Importers, an editor, an MCP server and several testers all need to write to the same model, which a folder of files does not support well, but files are still the best way to diff, review and share a model.

## Decision

- A database (SQLite first) is the canonical store. Multi-file JSON is the interchange format.
- Import and export are lossless for the **current state** of the model.
- Change history (revisions, audit data) stays in the database and is **never exported**. Moving a model to another store loses it.
- Exported files live in one folder per object type and are named by id only (`interactions/int_01J….json`), so renaming an object never moves its file. A generated `index.md` maps ids to names.
- Several testers share a store and take turns: per-object revision history, last write wins, no real-time merge.

## Consequences

- `@wasms/core/node` provides `loadFolder` and `writeFolder`; `wasms index` regenerates `index.md`.
- Hand-editing JSON is still possible but is no longer the main authoring path (see [0003](0003-identifiers.md)).
- The store itself is milestone M5; until then the JSON folder is the only persistence.
