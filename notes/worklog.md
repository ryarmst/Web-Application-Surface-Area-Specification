# Work log

One entry per finished piece of work, newest first. The commit messages carry the detail (`git log --stat <commit>`).

| Date | Work | Commits |
| --- | --- | --- |
| 2027-01-01 | Towards 1.0, 4 of 5: `style`, `transport` and `transports` in the protocol registry, `Interface.transport`, and `direction: outbound` for requests that the application sends, with `triggeredBy` and `outcome.outboundRef` (`WASMS-L023`, `WASMS-L024`, `WASMS-L211`, ADR 0036, [Orchestrator issue 76](https://github.com/ryarmst/The-Orchestrator/issues/76)). | (this commit) |
| 2027-01-01 | Towards 1.0, 3 of 5: `operation` on an Interaction says what it does, with the list of `Outcome.effect` as `primitives/effect.json` (`WASMS-L110`, `WASMS-L210`, ADR 0035). | (this commit) |
| 2027-01-01 | Towards 1.0, 2 of 5: `intendedAccess` on an Interaction says who should get in, and the analysis compares it with the Observations (`WASMS-A017`, `WASMS-A018`, `WASMS-L109`, `!` in `wasms matrix`, ADR 0034). | (this commit) |
| 2027-01-01 | Towards 1.0, 1 of 5: a parameter can carry a `default`, and `materialize` builds a request from defaults when no Observation is given (`source.basis`, diagnostic `no-default`, `WASMS-L022`, `WASMS-L209`, ADR 0033, [Orchestrator issue 86](https://github.com/ryarmst/The-Orchestrator/issues/86)). | (this commit) |
| 2027-01-01 | Protocols are described by data, first step: `registry/protocols.json` with the generated schema parts and `Protocol` type, signatures, parameter lists and labels read from it, a signature that an `x-` protocol names itself (`WASMS-L021`), and custom protocol names in the explorer and `wasms mcp` (ADR 0032, [Orchestrator issue 71](https://github.com/ryarmst/The-Orchestrator/issues/71)). | (this commit) |
| 2027-01-01 | Agent quick start ([The-Orchestrator issue 82](https://github.com/ryarmst/The-Orchestrator/issues/82)): `wasms init` starts a model folder, [docs/agent-mapping.md](../docs/agent-mapping.md) describes three ways to have an agent map an application, and `agent/` holds a Claude Code skill, an example `.mcp.json` and the rules for writing a model folder by hand. The Observation example in the authoring guide used `statusCode` where the schema has `status`. | (this commit) |
| 2027-01-01 | Review of the project against its goals: issues filed on the Orchestrator's board. Fixed on the way: deleting the last target of a Finding no longer breaks the explorer, `npx wasms` works after a first install, and [protocols.md](../docs/protocols.md#custom-protocols-x-) says what an `x-` protocol gets and what adding a protocol takes. | (this commit) |
| 2026-12-31 | Importer, from recordings of two whole test applications: requests that only got 404 or 410 are left out, ids in answers show which path segments are values, the order of the files does not matter for the mapping checks, several files in one import, and WebSocket messages. | (this commit) |
| 2026-12-31 | M6 phase L3, step 2: `ingest_capture` and `map_traffic` in `wasms mcp`, mapping decisions kept in the model and followed by later imports, `provenance.review`, State names on exchanges, and no verification by exchanges a language model linked (ADR 0031). | (this commit) |
| 2026-12-31 | M6 phase L3, step 1: the importer recognises GraphQL, SOAP and JSON-RPC operations, the renderer writes inline arguments and any SOAP element, and mapping checks compare a model with its traffic. The design of the phase is accepted ([l3-design.md](l3-design.md)). | (this commit) |
| 2026-12-31 | Four gaps in the review rule and verification closed: the request of verified Observations, changes after an acceptance, sources a language model names, and sources of a fact it changed (ADR 0026 and 0030 amended). | (this commit) |
| 2026-12-31 | Review of M6 phase L2: ways around the review rule closed, folder saves refuse stale changes, accepting a waiting change keeps later ones. `propose_changes` tried with two language models ([m6-plan.md](m6-plan.md#review-of-l2)). | (this commit) |
| 2026-12-31 | `@wasms/rest-transformer` removed: nothing used it since the Composer builds its requests with `@wasms/materialize`. | (this commit) |
| 2026-12-31 | Composer: REST and document requests are built by `@wasms/materialize`, as GraphQL and SOAP already were, so discriminators are sent. `materialize` gained what only `rest-transformer` did: repeated parameters, inputs whose value is not found, partly known expressions. | (this commit) |
| 2026-12-31 | Discriminators: a draft whose discriminator is incomplete or malformed counts as one without, comes after finished Interactions in matching and leaks nothing into signatures and summaries. A `document` body without a type is written as a form. | (this commit) |
| 2026-12-31 | Importer: refused sign-ins, sign-outs and other users' sessions told apart ([PR 10](https://github.com/ryarmst/Web-Application-Surface-Area-Specification/pull/10)). | `77e21c4` |
| 2026-12-30 | Seven fixes from the review of the importer: whose requests a named recording holds when it signs in again or as another user, the State of a known session, cookie `Domain` and `Path`, body types beside the headers, discriminators in request templates, and drafts in quick capture. | (this commit) |
| 2026-12-29 | Importer: States from a context file beside a HAR or `--state`, anti-CSRF tokens from pages, cookie attributes. Auth Schemes: `csrf` and more on companion tokens. `document` takes a `discriminator`, set for forms that send `_method`. Checked on four captures of Redmine 6.1.7: of 177 anonymous requests, 176 had been Unattributed and none is now. | (this commit) |
| 2026-12-29 | M6 phase L2: `propose_changes` in `wasms mcp`, the review rule for language-model writes (ADR 0030), and the explorer refuses stale saves ([m6-plan.md](m6-plan.md#l2-as-built)). | (this commit) |
| 2026-12-28 | The `@wasms` packages contain their compiled code and nothing else, and name exact versions of each other. `npm run check:packages` tests them in an empty project. Orchestrator work is tracked on its issues board. | (this commit) |
| 2026-12-28 | Engagements replace review status (ADR 0027), computation steps in Workflows (ADR 0028) and Technologies as objects (ADR 0029). Explorer: Workflow editor, Edit Mode and the other changes from the design review, and graph lines that avoid objects. | `f69c4be` |
| 2026-12-27 | M8 plan: testers suggest what selected traffic shows, and a queue holds the suggestions for processing. Replaces live sync ([plan-0.6.md](plan-0.6.md)). | (this commit) |
| 2026-12-23 | Test review: six redundant unit tests removed, and two that could not fail (the shared Interaction filter, the light theme's tokens) rewritten. | (this commit) |
| 2026-12-23 | `wasms mcp` fixes from two evaluations with language models ([m6-plan.md](m6-plan.md#evaluations-with-language-models)). | `791c9b4` |
| 2026-12-22 | M6 planned; phase L1: `@wasms/mcp` and `wasms mcp` (read-only query tools), raw and curl rendering for all four HTTP protocols ([m6-plan.md](m6-plan.md)). | `cbbf87c` |
| 2026-12-22 | Fixes from Gemini's review of M5 ([m5-plan.md](m5-plan.md#geminis-review-of-m5)). | `d654d55` |
| 2026-12-22 | M5 finished: questions settled as built, notes closed, open items moved to `TODO.md`; `main` fast-forwarded to `m5-store`, session branches removed. | `f481bd7` |
| 2026-12-20 | M5 fixes: `wasms verify` no longer verifies an Observation by the exchanges it was recorded from (ADR 0026 amended); traffic imports name a new application after its slug. | `fb7f603` |
| 2026-12-20 | M5 S2 and S5 merged into `m5-store`. | `822deaa` |
| 2026-12-20 | M5 S2: `wasms serve --store`, the explorer's `store` backend (saves as changesets), document history in the Inspector, and the changeset review queue (**Changes** view); store schema 3 (`settings`). Branch `claude/m5-serve-9d48c2`. | `1fc2b6a` |
| 2026-12-20 | M5 S5: OpenAPI import and export (`wasms import openapi`, `wasms export openapi`), offline verification (`wasms verify`, `provenance.corroboratedBy`) and provenance write rules in the store (ADR 0026). Branch `claude/m5-openapi-e35fbc`. | `863d0be` |
| 2026-12-20 | M5 S3 and S4 merged into `m5-store`. | `7d3b9fd` |
| 2026-12-20 | M5 S4: `@wasms/import` (HAR and Burp XML import, session attribution, re-import) and `wasms import`; quick-capture matching moved to `@wasms/core`; shopfront fixtures. | `02e2fb3` |
| 2026-12-20 | M5 S3: evidence links (store schema 2), the retention policy and `wasms evidence purge`. | `286a071` |
| 2026-12-20 | M5 S1: `@wasms/store` (SQLite store, changesets, history, revert, lossless folder import and export) and `wasms store`. | `32240ad` |
| 2026-12-20 | Notes and docs brought up to date; finished plans and reviews moved to `notes/archive/`; this log and `notes/README.md` added. | `6a51bba` |
| 2026-12-20 | CI: the explorer's Playwright tests run in the Playwright container. | `42857d3` |
| 2026-12-20 | Graph filter shared with the Surface Table. Explorer work merged into `main` and deployed. | `47f2282` |
| 2026-12-20 | Explorer E4 (analysis rules A001–A016, `wasms analyze`, Validator, suppressions, matrix and composer additions) and E5 (Glossary, hover definitions, graph modes and lenses, export), with fixes from Gemini's review. | `cc599ac`, `42178f9` |
| 2026-12-19 | Explorer E3: `wasms serve`, the local server backend and application management, with review fixes. | `fb7f79b`, `6977079` |
| 2026-12-19 | Explorer E0–E2: workbench shell, reference index, Surface Table, graph, authoring. | `5a895ae` |
| 2026-12-17 | Scanner integration: sessions, Criteria, vectors, request templates. Fixes from the agent mapping experiment. | `3298798`, `4e9a319` |
| 2026-12-17 | WASMS 0.6 (M0–M4): clean break from 0.5, core library, CLI, examples, docs, review fixes. | `a94f1d7`, `6344085`, `f516a1a` |
| 2026-12-12 to 12-17 | 0.5 review, 0.6 decisions and plan, Gemini reconciliation. | `acd1665` |
| 2026-07-21 to 07-29 | Versions 0.1 to 0.5. | `238f965` to `4fe89c5` |
