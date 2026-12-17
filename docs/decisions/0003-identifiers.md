# ADR 0003: Identifiers

- Status: Accepted
- Date: 2026-12-17
- Review findings: F7, Q7, R6 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

0.5 ids were hierarchical (`acme:store:iface:rest-api:get-profile`). Renaming or moving anything changed ids and broke references, and the hierarchy duplicated what references already said.

## Decision

- Every document id is a **type prefix plus a ULID**: `app_`, `tgt_`, `ifc_`, `int_`, `obs_`, `shp_`, `ent_`, `st_`, `ctx_`, `rol_`, `prn_`, `auth_`, `wf_`, `ctl_`, `fnd_`. The prefix table lives in `registry/object-types.json`.
- Reference properties use per-type patterns (`schemas/meta/ids.json`, generated), so a reference to the wrong type fails validation.
- Ids never change. `name` and the optional `slug` are for people and may change freely.
- The interchange format accepts ULIDs only; slugs are never references. Authoring accessibility comes from tools (editor, CLI scaffolding with `wasms new-id`, Burp extension, MCP server), not from readable ids.

## Consequences

- ULIDs sort by creation time, which keeps exports stable and diffs readable.
- Hand-written examples need generated ids; the examples are built by script.
- `wasms migrate` maps 0.5 ids to new ULIDs and reports the mapping.
