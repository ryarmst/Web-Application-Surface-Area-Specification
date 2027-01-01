# TODO

The open work for WASMS, in one list. The milestone plan is in [notes/plan-0.6.md](notes/plan-0.6.md). [notes/README.md](notes/README.md) shows the current state and who is working on what. Scanner-integration items are tracked in [TODO-http-engine-integration.md](TODO-http-engine-integration.md).

## Done in 0.6

- [x] M0–M4 (2026-12-17): spec 0.6 structure and behaviour, registries and generated artifacts, four examples, `@wasms/core` and the `wasms` CLI, lint rule ids, ADRs, CHANGELOG, CI, GitHub remote
- [x] Scanner integration (2026-12-17): `unauthenticated`, session checks, Criteria grammar and vectors, `@wasms/materialize`, wire evidence, write-back conventions
- [x] M7 (2026-12-20): the explorer as an editor, `wasms serve`, `wasms analyze` and the Validator, Glossary, graph views and lenses
- [x] M5 (2026-12-22): the SQLite store with changesets, history and revert; `wasms serve --store` with document history and the review queue; evidence retention and `wasms evidence purge`; HAR, Burp and OpenAPI import, OpenAPI export; offline `wasms verify` and provenance write rules ([notes/m5-plan.md](notes/m5-plan.md))
- [x] Typed fixture per type checked against the schemas (`types.fixtures.ts`, `types.test.ts`)

## Next milestones

- [ ] **M6** LLM access ([plan](notes/m6-plan.md)): L1 `wasms mcp` with the query tools and L2 writing are done; next L3 mapping traffic ([design](notes/l3-design.md); the importer, the checks and the mapping tools are done and [tried](notes/m6-plan.md#trial-of-l3-mapping); the review board is next), L4 discovery, L5 protocol definitions
- [ ] **M8** Burp Montoya extension
- [ ] **Later** Orchestrator (tracked on [its issues board](https://github.com/ryarmst/The-Orchestrator/issues)). Decided 2027-01-01: test cases (checks) stay outside the spec, in a format of their own that is kept in [Scan-checks](https://github.com/ryarmst/Scan-checks)

## Open

- [ ] Publish schemas at `https://wasms.dev/schemas/0.6/` (the URLs are ids today, not hosted)
- [ ] Extend the typed fixtures to cover every optional field, not only those the examples use
- [ ] Analysis: per-Interaction authorization coverage (`WASMS-L205` works per Interface; `wasms matrix` shows per-Interaction gaps)
- [ ] Explorer: split `base.css` by area (deferred from the E5 review)
- [ ] Store: let `createApp` hold a changeset pending, and drop the importer's workaround for a pending import into a new application
- [ ] Review rule and verification: one gap for Ryan to decide on, edits in a folder ([m6-plan.md](notes/m6-plan.md#decisions-for-ryan))
- [ ] Store: reverting a changeset over later changes could keep changes to other facts, as accepting now does
- [ ] `wasms mcp`: show that a person edited an object, and let a model read and withdraw its waiting changes ([trial](notes/m6-plan.md#trial-of-propose_changes))
- [ ] Mapping, from the [trial](notes/m6-plan.md#trial-of-l3-mapping): tell SOAP users apart by their WS-Security user name; list exchanges with filters and full hashes in `wasms mcp`; no `allowed` for 405, 409, 415 or a GraphQL answer with a refused field; an open point for API keys; keep a refresh token out of the model whatever its variable is called; `no-fit` for one request
- [ ] Stale saves: accepted analysis results (suppressions) and models kept in the browser are still last write wins
- [ ] Store: reverting a purge changeset can restore references to evidence files the purge deleted
- [ ] Scanner integration: redaction vectors, WebSocket materialisation, wire-record retention ([details](TODO-http-engine-integration.md#open))
