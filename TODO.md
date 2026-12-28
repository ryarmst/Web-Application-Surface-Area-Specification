# TODO

The open work for WASMS, in one list. The milestone plan is in [notes/plan-0.6.md](notes/plan-0.6.md). [notes/README.md](notes/README.md) shows the current state and who is working on what. Scanner-integration items are tracked in [TODO-http-engine-integration.md](TODO-http-engine-integration.md).

## Done in 0.6

- [x] M0–M4 (2026-12-17): spec 0.6 structure and behaviour, registries and generated artifacts, four examples, `@wasms/core` and the `wasms` CLI, lint rule ids, ADRs, CHANGELOG, CI, GitHub remote
- [x] Scanner integration (2026-12-17): `unauthenticated`, session checks, Criteria grammar and vectors, `@wasms/materialize`, wire evidence, write-back conventions
- [x] M7 (2026-12-20): the explorer as an editor, `wasms serve`, `wasms analyze` and the Validator, Glossary, graph views and lenses
- [x] M5 (2026-12-22): the SQLite store with changesets, history and revert; `wasms serve --store` with document history and the review queue; evidence retention and `wasms evidence purge`; HAR, Burp and OpenAPI import, OpenAPI export; offline `wasms verify` and provenance write rules ([notes/m5-plan.md](notes/m5-plan.md))
- [x] Typed fixture per type checked against the schemas (`types.fixtures.ts`, `types.test.ts`)

## Next milestones

- [ ] **M6** LLM access ([plan](notes/m6-plan.md)): L1 `wasms mcp` with the query tools is done; next L2 writing, L3 mapping traffic, L4 discovery, L5 protocol definitions
- [ ] **M8** Burp Montoya extension
- [ ] **Later** Orchestrator (tracked on [its issues board](https://github.com/ryarmst/The-Orchestrator/issues)); decide whether TestCases and a check registry belong in the spec

## Open

- [ ] Publish schemas at `https://wasms.dev/schemas/0.6/` (the URLs are ids today, not hosted)
- [ ] Extend the typed fixtures to cover every optional field, not only those the examples use
- [ ] Analysis: per-Interaction authorization coverage (`WASMS-L205` works per Interface; `wasms matrix` shows per-Interaction gaps)
- [ ] Explorer: split `base.css` by area (deferred from the E5 review)
- [ ] Store: refuse stale saves from the explorer (expected revisions, a conflict and "save anyway"); saves are last-write-wins today ([details](notes/m5-plan.md#finishing-m5))
- [ ] Store: let `createApp` hold a changeset pending, and drop the importer's workaround for a pending import into a new application
- [ ] Store: reverting a purge changeset can restore references to evidence files the purge deleted
- [ ] Scanner integration: redaction vectors, GraphQL argument values, WebSocket materialisation, wire-record retention ([details](TODO-http-engine-integration.md#open))
