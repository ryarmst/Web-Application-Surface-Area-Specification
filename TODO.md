# TODO

The open work for WASMS, in one list. The milestone plan is in [notes/plan-0.6.md](notes/plan-0.6.md). [notes/README.md](notes/README.md) shows the current state and who is working on what. Scanner-integration items are tracked in [TODO-http-engine-integration.md](TODO-http-engine-integration.md).

## Done in 0.6

- [x] M0–M4 (2026-12-17): spec 0.6 structure and behaviour, registries and generated artifacts, four examples, `@wasms/core` and the `wasms` CLI, lint rule ids, ADRs, CHANGELOG, CI, GitHub remote
- [x] Scanner integration (2026-12-17): `unauthenticated`, session checks, Criteria grammar and vectors, `@wasms/materialize`, wire evidence, write-back conventions
- [x] M7 (2026-12-20): the explorer as an editor, `wasms serve`, `wasms analyze` and the Validator, Glossary, graph views and lenses
- [x] Typed fixture per type checked against the schemas (`types.fixtures.ts`, `types.test.ts`)

## Next milestones

- [ ] **M5** Store, changesets and importers ([notes/m5-plan.md](notes/m5-plan.md))
- [ ] **M6** MCP server with query tools and validated write tools
- [ ] **M8** Burp Montoya extension
- [ ] **Later** Orchestrator (tracked in `~/Orchestrator/TODO.md`); decide whether TestCases and a check registry belong in the spec

## Open

- [x] Changeset review queue in the explorer (left from M7; built in M5 S2: the **Changes** view under `wasms serve --store`)
- [ ] Publish schemas at `https://wasms.dev/schemas/0.6/` (the URLs are ids today, not hosted)
- [ ] Extend the typed fixtures to cover every optional field, not only those the examples use
- [ ] Analysis: per-Interaction authorization coverage (`WASMS-L205` works per Interface; `wasms matrix` shows per-Interaction gaps)
- [ ] Explorer: split `base.css` by area (deferred from the E5 review)
- [ ] Scanner integration: redaction vectors, GraphQL argument values, WebSocket materialisation, wire-record retention ([details](TODO-http-engine-integration.md#open))
