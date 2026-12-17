# TODO

The milestone plan is in [notes/plan-0.6.md](notes/plan-0.6.md). This list tracks what is open.

## Done in 0.6 (M0–M4)

- [x] Spec 0.6 structure and behaviour (ids, refs, `$schema`, provenance, protocols, Observations, sessions, Auth Schemes, Controls, Findings, evidence)
- [x] Registries and generated schema artifacts with a CI staleness check
- [x] Examples: Acme Store SPA, GraphQL, SOAP, OAuth authorization code
- [x] `@wasms/core` and the `wasms` CLI (validate, lint, matrix, index, migrate, new-id, rules)
- [x] Lint rule spec with ids; ADRs; CHANGELOG; CI workflow
- [x] REST transformer and explorer on the 0.6 model
- [x] Git remote (GitHub)

## Open

- [ ] Publish schemas at `https://wasms.dev/schemas/0.6/` (the URLs are ids today, not hosted)
- [x] Check the hand-written TypeScript types against the schemas (one typed fixture per type: `types.fixtures.ts`)
- [ ] Extend the typed fixtures to cover every optional field, not only those the examples use
- [ ] Explorer: compose GraphQL and SOAP requests
- [ ] Scanner integration: remaining items in [TODO-http-engine-integration.md](TODO-http-engine-integration.md)
- [ ] Lint: per-Interaction authorization coverage (today `WASMS-L205` works per Interface; `wasms matrix` shows per-Interaction gaps)

## Next milestones

- [ ] **M5** SQLite store with revisions; lossless JSON import/export; evidence store with retention and purge; automatic verification by replay and corroboration; optional changeset review queue; HAR/Burp XML importer; OpenAPI import and export
- [ ] **M6** MCP server with query and validated write tools
- [ ] **M7** Explorer becomes the editor, with an API server
- [ ] **M8** Burp Montoya extension
- [ ] **Later** Orchestrator (tracked separately); decide whether TestCases and a check registry belong in the spec
