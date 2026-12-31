# M5 plan: store, changesets and importers

Status: **accepted 2026-12-20; SQLite chosen** (question 1). Questions 2 to 5 took the recommended answers (see the end). **Done 2026-12-22:** all five phases (S1 to S5) built, merged on `m5-store` and fast-forwarded into `main`; see "Finishing M5". The scope comes from milestone M5 in [plan-0.6.md](plan-0.6.md) and the decisions behind it: F8 and [ADR 0002](../docs/decisions/0002-storage-and-interchange.md) (storage), F1, Q6 and [ADR 0006](../docs/decisions/0006-evidence.md) (evidence), F16, Q5 and [ADR 0011](../docs/decisions/0011-provenance-and-verification.md) (provenance and verification), F22 (Burp import) and F24 (OpenAPI).

## Goal

A model lives in a database. Importers, the explorer, the CLI and later the MCP server (M6), the Burp extension (M8) and the orchestrator all write to it, and every write is recorded with who made it and why. JSON folders stay the interchange format: import and export are lossless for the current state, so a model can still be diffed, reviewed and shared in git.

## Database: SQLite now, Postgres later if needed

**Decided 2026-12-20: SQLite for M5, behind a store interface that a Postgres implementation can fill later.** ADR 0002 already said "SQLite first".

SQLite fits how WASMS is used today:

- Testers take turns on a model, with last write wins (decided 2026-12-14). SQLite allows one writer at a time and any number of readers (WAL mode), which covers that. Imports of thousands of documents run as single transactions.
- Every writer other than the CLI goes through one server process (`wasms serve` now, the MCP server in M6), so the database never needs network access of its own. The Burp extension and the orchestrator talk to that server, not to the database.
- It needs no setup. `wasms import har capture.har` works on a laptop with nothing running, and CI and the unit tests use a temporary file. A store is one file plus an evidence folder, so it is easy to back up or hand over.
- Model sizes are small for a database. The explorer's scale fixture (1,000 Interactions, about 4,900 objects) and models a hundred times larger fit easily. Evidence bodies are files on disk by hash (F1), so the database holds only metadata.
- Node 22 includes SQLite (`node:sqlite`, SQLite 3.54 in the current `node:22` image, with JSON functions), so there is no native module to build. Node 22 marks it experimental and prints a warning once. `better-sqlite3` is the fallback if its API changes.

Postgres would become worth its setup cost in any of these cases:

- several people or tools write the same model at the same moment, from different machines, without a server in front;
- WASMS runs as a central multi-team service holding many engagements, with per-user permissions in the database;
- queries across many applications need indexed JSON searches at a scale SQLite handles poorly.

None of these is planned before 1.0. To keep the switch cheap, the store code uses plain SQL (no SQLite-only features beyond JSON functions, which Postgres also has), keeps all SQL in one module, and runs its test suite through the store interface, so a Postgres version can run the same tests.

## Design

### Store layout

A store is a folder holding `store.sqlite`, `evidence/<hex>.json` and `wire/<hex>.json`; the CLI defaults to `.wasms/store` in the current folder. A store holds many applications, and they share evidence files.

| Table | Holds |
| --- | --- |
| `applications` | slug, Application id, created and updated times |
| `documents` | current state: id, application, type, JSON text, revision number, deleted flag |
| `changes` | each document's part in a changeset: id, revision (once applied), the revision it was based on, JSON (or null for a delete), path. A document's history is its applied changes. |
| `changesets` | one per write: id, application, actor, source (`manual`, `import`, `llm`, `scan`, `explorer`), tool, message, time, status (`applied`, `pending`, `rejected`, `reverted`) |
| `exchanges` | evidence metadata: hash, application, method, URL, status, content type, sizes, start time, pinned, retention state |
| `evidence_links` | (S3) which Observation, Finding or Control refers to which exchange (derived on write, used by retention and purge) |
| `wires` | wire records linked to each application |
| `suppressions` | what `.wasms/suppressions.json` holds today, one list per application |
| `settings` | (S2) what `.wasms/settings/` holds today |

Every write goes through `apply(slug, { put, delete }, meta)`. The changeset validates every document against its schema, refuses the whole write if one fails (as `wasms serve` does now), bumps revisions, and records who made the change. Reverting a changeset writes a new changeset that restores the earlier revisions.

### Packages and commands

- **`@wasms/store`** (new package): the store interface, the SQLite implementation, import and export of folders, retention and purge.
- **`@wasms/import`** (new package): HAR, Burp XML and OpenAPI importers, and OpenAPI export. Importers produce changesets and never touch the database directly, so they also work on a plain folder.
- **CLI:** `wasms store init | list | import <folder> | export <app> <folder> | log <app> | show | accept | reject | revert <changeset>` (built in S1), `wasms import har|burp|openapi <file> --app <slug>`, `wasms export openapi`, `wasms evidence purge [--dry-run]`.
- **`wasms serve`:** serves a store as well as folders. The explorer gets a fourth backend kind, `store`, behind the existing `WorkspaceBackend` interface, plus document history and the changeset review queue left over from M7.

### Importers

- **HAR and Burp XML:** each request becomes an Exchange (`toExchange`). Exchanges are grouped by Interface (scheme, host and base path) and by Interaction signature, with `inferPathTemplate` turning `/orders/123` into `/orders/{orderId}`. JSON bodies give inferred Shapes. Each exchange is attributed to a State through the Auth Schemes' `sessionIdentifiers` (Q1). Unknown sessions go to an "Unattributed" State for the tester to assign. The result is a pending or applied changeset with provenance `origin: observed`, `verified: false`.
- **Re-import:** a second import of overlapping traffic matches existing Interactions by signature and adds Observations and evidence, instead of creating duplicates.
- **OpenAPI import** creates Interfaces, Interactions and Shapes with `origin: documented`. **OpenAPI export** is one-way and lossy (REST only, F24).

### Verification

ADR 0019 keeps request execution outside WASMS. M5 therefore verifies **offline**:

- **Evidence:** an Observation whose linked exchanges all pass its response signature (the A001 check) can be marked verified, unless it was recorded from those exchanges (origin `observed`).
- **Corroboration:** a fact recorded by two independent sources (for example an import and a scan write-back) is verified.
- **Rules:** writes from `llm` are never marked verified by their own source. A `manual` write may set `verified` directly.

Live replay (sending the request again) belongs to the orchestrator and http-engine, which write their results back as a `scan` changeset.

### Evidence retention

ADR 0006's policy, applied by the store: keep the first and latest exchange per Observation and every exchange where the disposition changed. Bodies are capped at 256 KiB and static and binary bodies are skipped at ingest (`toExchange`; see "S3 as built"), and exchanges that are pinned or linked to a Finding are never dropped. `wasms evidence purge` applies the policy and reports what it removed (`--dry-run` lists it). Wire records follow their exchange ([TODO-http-engine-integration.md](../TODO-http-engine-integration.md)).

## Phases

Each phase ends with passing CI, tests for what it added, and a short demo.

| Phase | Content | Done when |
| --- | --- | --- |
| **S1 Store core** | `@wasms/store`: schema, `applyChangeset`, history, revert, folder import and export, `wasms store` commands | Every example imports and exports back to identical files; history and revert pass their tests |
| **S2 Serve and explorer** | `wasms serve` over a store; `store` backend in the explorer; document history in the Inspector; changeset review queue | The explorer edits a stored model, shows each document's history and accepts or rejects a pending changeset; Playwright covers it |
| **S3 Evidence** | Evidence in the store, `evidence_links`, retention, `wasms evidence purge`, wire-record retention | Purge on a test store keeps exactly the exchanges the policy names |
| **S4 HAR and Burp import** | `@wasms/import`: grouping by signature, path templates, Shape inference, session attribution, re-import | Importing a capture of a test application (one of the `~/projects/wasms-targets` applications, such as `shopfront`) gives Interactions, States and Observations that lint cleanly at the `mapped` level |
| **S5 OpenAPI and verification** | OpenAPI import and export; offline verification; provenance write rules | Verification marks the examples' evidence-backed Observations verified, and the write rules are tested |

S1 comes first. After it, S3 and S4 touch different code and can run in parallel sessions. S2 can run alongside S4 once S1 has settled the store interface.

## S1 as built

- `@wasms/store` with the `Store` interface (`src/types.ts`) and `SqliteStore`; folder import and export; `wasms store` commands. 21 store tests and 2 CLI tests. The four examples export back to byte-identical files, `index.md` included.
- Documents are stored as their canonical export text, so a folder written by hand in another format exports in the standard one. Each document keeps the path it was imported from.
- `wasms store import --update` brings an application in line with a folder: changed documents are written and documents missing from the folder are deleted, as one changeset. A changeset is recorded only when something changed.
- Accepting a pending changeset, or reverting an applied one, is refused when a document changed in between, unless forced.
- Folder import refuses a folder with an unreadable file instead of skipping it.
- Deleting an application leaves its evidence files on disk; the purge command (S3) removes files nothing links.

## S3 as built

- `evidence_links` (store schema 2): one row per reference to an exchange, with the document, JSON Pointer, Observation, kind (`sample`, `provenance`, `reference`), role and pinned flag. A reference is a `sha256:` string under a key named `evidence`, the same test as `WASMS-L002`, so GraphQL document and client bundle hashes are not links. The links are rewritten for each document that `makeCurrent` writes (applied writes, accept, revert), held apart for pending changesets until accepted or rejected, and removed with the application by `deleteApp`. Opening a schema 1 store adds the table and fills it from current documents and pending changesets.
- **Retention unit:** an Observation's `evidence` entries. Only these are ever unlinked. References from Findings, Controls, technologies and provenance outside the Observations keep their exchanges.
- **Kept:** first and latest by `startedDateTime` (exchanges without one come after, in reference order); disposition changes; pinned (on the exchange or the evidence entry); linked to a Finding; referenced by a pending changeset, so accepting it later cannot leave a dangling reference; one representative of every other distinct exchange.
- **Duplicates:** the same method, URL, request body, response status and response body (the original body's hash when it was truncated). Headers are left out. ADR 0006 names first, latest and disposition changes; reading "drop duplicates" as "keep one of each distinct exchange" means an exchange that shows something new is never dropped.
- **Disposition change:** an Observation has one disposition at a time, so a change shows across the Interaction's revisions. When a revision gives an Observation a disposition different from the one before (not a first assignment), the exchanges that revision added mark the change, or the latest one it then held if it added none. A revision that deletes the Interaction resets this. An entry with `role: "disposition-change"` also counts. The other roles (`first`, `latest`, `representative`) are labels; the store works them out itself and does not rewrite them.
- **Purge:** dropped references leave the Observation's `evidence` and `provenance.evidence` as one changeset (source `cli`, tool `wasms evidence purge`). A dropped exchange that no Observation of the Interaction still samples also leaves the Interaction's other provenance lists. Then the application drops exchanges no current or pending document refers to (unless pinned) and wire records that no exchange it keeps refers to; wire records follow their exchange, as ADR 0023 asks. Last, files no application holds are deleted, whatever `--app` says, which covers files left by `deleteApp`. `--dry-run` reports the same and writes nothing. The purge refuses with a conflict if a document changes between planning and writing.
- **Body caps and static bodies:** applied at ingest by `toExchange` only, not by `putExchange`. Trimming changes the entry and therefore the hash, so the store cannot trim an exchange that documents already refer to, and a pinned exchange may be deliberately untrimmed.
- `putExchange` with `pinned` on an exchange the application already holds now pins it (S1 ignored the second put).
- `@wasms/store`: 11 new tests (32 in all); CLI: 2 new tests for `wasms evidence purge`.
- **Limits:** reverting a purge changeset restores references whose files may already be deleted. A purge that runs while another process is between writing an evidence file and recording it could delete that file; every writer goes through one process today.

## S4 as built

Built 2026-12-20 on branch `claude/m5-import-7b68c8` (from `m5-store`). Details: [packages/import/README.md](../packages/import/README.md).

- `@wasms/import`: HAR 1.2 and Burp XML parsers, `planImport` (pure: documents in, documents and exchanges out), `importIntoStore` and `importIntoFolder`; `wasms import har|burp <file> --app <slug> [--store] [--pending] [--out] [--keep-static]`. 20 package tests and 2 CLI tests.
- The explorer's quick-capture logic moved to `@wasms/core` (`capture.ts`: template matching, `inferShape`, parameter scaffolding, Inputs, `classifyExchange`), and the explorer and the importer both use it. `inferShape` now reads base64-encoded JSON, and parameter scaffolding reads multipart parts.
- `inferPathTemplate` also treats a short prefix joined to six or more letters and digits (`ord_7c1f00a1`, `cus_NfA2bQc9`) as an id ([docs/protocols.md](../docs/protocols.md#path-template-inference-for-importers)).
- With no Auth Scheme in the model, the importer infers one (session cookie with rotation, CSRF companion token, Bearer, Basic). Sign-ins name Principals; rotated session values follow their sender. Hashes of attributed session values are kept on each State under `extensions["x-wasms-import"]`, so a later capture without the sign-in is attributed.
- Result on the recorded shopfront capture (66 requests, two users and anonymous): 59 imported, 7 static skipped, 32 Interactions, 3 States, 53 Observations, no unattributed requests; 0 lint errors; 33 `mapped` warnings (32 `WASMS-L101` for undescribed Interactions, 1 `WASMS-L107` for a list only seen empty); 2 `scan-ready` notes (`WASMS-L203`: no login Workflow). Importing the same file again records no changeset.
- Compared with shopfront's ground truth: every endpoint the capture exercised is modelled, and every planted vulnerability's endpoint except VULN-08 (WAF bypass across `/api/*`) and VULN-11 (WebSocket, which HAR cannot hold). `role` on `PATCH /api/me` (VULN-03) is missing because the capture never sends it. Bob's 404 on Alice's order is `not-found`; the ground truth calls it a denial disguised as a 404. Staff endpoints were not captured (two customer accounts only).
- Store gaps worked around: `createApp` cannot hold a changeset pending, so a pending import into a new application creates it from the Application alone and queues the rest; exchanges are stored at once even for a pending changeset, because evidence is not part of changesets.
- **Accepted by Ryan 2026-12-20:** session hashes under `extensions["x-wasms-import"].sessionHashes` on each State (no schema field); the `inferPathTemplate` rule for ids such as `ord_7c1f00a1`; and both store workarounds above.

## S2 as built

Built 2026-12-20 on branch `claude/m5-serve-9d48c2` (from `m5-store`). Details: [apps/explorer/README.md](../apps/explorer/README.md#editing-a-store-with-wasms-serve---store).

- **`wasms serve`** takes `--store <dir>`, `--app <slug>` (repeatable) and `--actor <name>`. With no workspace folder it serves the store found as `wasms store` finds it (`--store`, `$WASMS_STORE`, `.wasms/store`); with a folder, a store is added only with `--store`, so `wasms serve <folder>` behaves as before. The store API is a new module, `packages/cli/src/serve-store.ts`, under `/api/store/apps/…`; the HTTP helpers moved to `serve-http.ts`. Every write is a changeset with source `explorer`, tool `wasms serve` and the actor (default: the user running the server). Several applications are served; `--app` limits them and then the explorer cannot create or delete store applications.
- **Explorer:** a fourth backend kind, `store` (`src/backends/store.ts`). A save sends all changed and deleted documents as one changeset (`saveChanges`, a new optional backend method), with the edits' labels as its message. Schema failures come back as 422, as for folders.
- **History** is an Inspector tab for store applications: revisions newest first (who, source, tool, message, time, reverted or revert), each shown as a line diff against the revision before or as content, with **Revert changeset** (conflicts listed, then **Revert anyway**). An Observation shows its Interaction's history.
- **Review queue:** a **Changes** view (`#/app/<slug>/changes[/<changeset>]`), with the pending count on its tab. It lists pending changesets (or all), shows each document as a diff against the revision its author saw, marks documents changed since (`conflict`), and accepts, rejects or reverts. An accept refused for conflicts lists them and offers **Accept anyway**.
- **Writes by other programs:** the server polls each watched application once a second (latest changeset, pending count, update time, evidence count) and sends a change event; its own writes do not trigger one. The explorer reloads the application (unsaved edits are kept, as for folders) and the history and queue read again.
- **Store:** schema 3 adds `settings` (store-wide, for explorer layouts when no workspace folder is served; migrated on open). `history` now gives each revision its changeset's tool, status, `revertOf` and `revertedBy`; `documentAt(slug, id, revision)` reads one revision. `plan`, `record` and `makeCurrent` are unchanged.
- **Delete** of a store application exports its current state to `<store>/trash/<slug>-<time>/` first, then deletes it with its history.
- **Item 6 not done:** the review queue does not need `createApp` to hold a changeset pending. The importer's workaround (create the application from its Application document, queue the rest) shows in the queue as one pending changeset with every other document, which reads well; `packages/import` is unchanged.
- **Tests:** `@wasms/store` 3 new tests (settings, history fields, `documentAt`; 38 in all); CLI 11 new (`serve-store.test.ts`; 41 in all); explorer 8 new unit tests (`s2.test.ts`) and 8 Playwright tests (`e2e/store.spec.ts`: edit, schema refusal, history and revert, reject, forced accept, a pending HAR import accepted, a write by another program).
- **Limits:** saves are last-write-wins, as for folders: a save does not check the revision it was based on, so an edit made in the explorer while another program changed the same document overwrites it (the status bar says so on reload). Revisions are diffed as JSON text lines, not by field.

## S5 as built

Built 2026-12-20 on branch `claude/m5-openapi-e35fbc` (from `m5-store`). Details: [packages/import/README.md](../packages/import/README.md#openapi) and [ADR 0026](../docs/decisions/0026-offline-verification-and-write-rules.md).

- **OpenAPI import:** `wasms import openapi <file> --app <slug> [--base-url] [--store] [--pending] [--out]`, with `planOpenApi` (pure), `importOpenApiIntoStore` and `importOpenApiIntoFolder` in `@wasms/import`. It reads OpenAPI 3.0 and 3.1, JSON or YAML, through the `yaml` package (no YAML parser was in the tree; `yaml` has no dependencies). The import creates Target Scopes, a `rest` Interface, Interactions, Shapes and Auth Schemes, all `origin: documented`, `verified: false`.
  - An operation whose signature matches an existing Interaction (from traffic or by hand) fills in what the model lacks and adds the spec to `provenance.corroboratedBy`. An Interaction from an earlier spec import is refreshed instead. Importing the same spec again changes nothing.
  - A spec has no States, so documented responses and per-operation security are kept on the Interaction under `extensions["x-wasms-openapi"]`, for export.
- **OpenAPI export:** `wasms export openapi <folder> | --app <slug> [--out file.json|.yaml]`, `exportOpenApi(graph)`. It writes OpenAPI 3.1 from `rest` Interactions, with documented responses plus statuses only Observations show. It reports what it leaves out: other protocols, a second Interaction on the same method and path, discriminators, and States, Findings and the rest.
  - On the examples: simple-spa gives 7 operations (its home page is a `document` Interaction), oauth-flow gives 2 (two token grants share `POST /oauth2/token`), and graphql-api and soap-service give none.
  - The bookshop test spec round-trips: the same operations, parameters, bodies, responses and security, and importing the export gives the same Interactions.
- **Offline verification:** `verifyGraph` in `@wasms/core`, `verifyApp` in `@wasms/store`, and `wasms verify <folder> | --app <slug> [--dry-run] [--pending]`, which writes one `cli` changeset.
  - **Evidence:** an Observation whose linked exchanges all pass is verified. The Observation's own signature decides; without one, the Interface's default signature for its disposition; without that, its recorded status and content type. Nothing WASMS-A001 reports may contradict it. A001 and verification now share `judgeEvidence`, and A001's results are unchanged.
  - **Corroboration:** two independent sources, meaning `provenance.source` plus `corroboratedBy`, plus, for an Interaction, its Observations that carry their own `observed` or `manual` provenance. Sources must be named and different, and not both inferences.
  - Verification never unmarks a fact. It reports contradictions instead.
- **Schema:** `provenance.corroboratedBy` (optional; origin, source, sourceRef, evidence).
- **Write rules** (`checkWriteRules`, called from the store's `plan`, so from `apply` and `createApp`):
  - `llm`: may not create or change a fact (a document or an Observation) and leave it verified, whether by its own flag or the one it inherits.
  - `scan`: may verify facts recorded before it, not facts it creates.
  - `manual`, `explorer`, `cli` and `import`: may set `verified`.
  - `import` is open because `wasms store import` (folder import) uses it to carry models as authored. The traffic and OpenAPI importers write `verified: false` themselves.
- **Results:**
  - As built, verification marked all 7 evidence-backed Observations of the examples, and 72 facts on the shopfront capture with the spec imported over it. Most of those Observations came from traffic, so their exchanges passed by construction. See "After the S2 and S5 merge" for the change.
- **Tests:** 5 in `@wasms/core`, 6 in `@wasms/store` (write rules and `verifyApp`), 10 in `@wasms/import` (OpenAPI) and 3 for the CLI.
  - Two S1 store tests had an `llm` changeset rename a verified Role. They now propose `verified: false`, as the rules require.
- **Accepted by Ryan 2026-12-20:** ADR 0026 as written (the rules table, `import` left open; the origin given to Observations verified by evidence was changed after the merge); the `provenance.corroboratedBy` schema field; the `x-wasms-openapi` extension for documented responses; the `yaml` dependency. The weak evidence check on importer-derived Observations stays as described above for now.

## After the S2 and S5 merge

Fixes made on `m5-store` after merging S2 and S5 (2026-12-20), at Ryan's request:

- **Verification no longer verifies an Observation by the exchanges it came from.** An Observation with origin `observed` was recorded from its exchanges. The HAR and Burp importers group exchanges by the same disposition test and propose the signature from the status and content type, so the check always passed. Its exchanges are still checked for contradictions, and the report lists it under `selfRecorded`. The CLI prints one line with the count. A scan's replay, a second source or a person verifies it. An Observation verified by evidence now keeps the origin it inherited (`documented`, `manual`) instead of being given `observed`. [ADR 0026](../docs/decisions/0026-offline-verification-and-write-rules.md) is amended to match.
  - On the examples, evidence now verifies 2 Observations (simple-spa's manual one and soap-service's documented one). The other 5 were recorded from traffic. On the shopfront capture with the spec imported over it, a dry run marks 19 facts, all by corroboration, and reports 53 Observations as recorded from their own exchanges.
- **Imported applications are named after the slug.** A traffic import that creates the application names it `--name`, or else the `--app` slug (for `--out`, the folder name), not the host (`127.0.0.1:8081`). The description still records the origin. OpenAPI import still uses the spec's title.
- Two S2 tests queued `llm` writes that left documents verified, which the S5 rules refuse. They now propose `verified: false`.

## Finishing M5

Plan written 2026-12-22, after all five phases were merged on `m5-store`.

- [x] Settle the plan's questions as built (below).
- [x] Close the notes: `TODO.md`, `plan-0.6.md`, the status board, the work log.
- [x] Move what M5 leaves open to `TODO.md` (below).
- [x] Run the full check and Playwright on the final tree.
- [x] Fast-forward `main` to `m5-store` locally.
- [x] Remove the merged session worktrees and local branches.
- [x] Push `main` (CI and the GitHub Pages deploy passed), and delete the merged branches on GitHub (`explorer-workbench`, `fix-0.6.1`, `wasms-0.6`, `wasms-engine-integration`).

**Left open, moved to `TODO.md`:**
- Refuse stale saves (done in M6 phase L2, by comparing content: [m6-plan.md](m6-plan.md#l2-as-built)). Explorer saves are last-write-wins, though each change records its base revision. The store could take expected revisions and refuse with a conflict, as accept and revert already do. It matters little while the explorer reloads within a second of another program's write. It needs the explorer to keep each document's revision and offer "save anyway".
- Let `createApp` hold a changeset pending, so a pending import into a new application does not need the importer's workaround (S4).
- Reverting a purge changeset restores references whose files may already be deleted (S3 limit).

## Gemini's review of M5

Reviewed 2026-12-22 (`gemini/m5-review.md`, 18 items). Each point was checked against the code, and the bugs reproduced with failing tests before they were fixed. The CHANGELOG lists the fixes. The checks also found three things the review did not:

- The OpenAPI importer, like the exporter, turned an unmappable security requirement into anonymous access.
- A request body that is not an object (an array, say) was written with `bodyPath: ""`, which the schema refuses, so the whole import failed. It now has no `bodyPath`, which means the whole body.
- A `wireRef` added to a stored exchange was lost from the database too, so a purge would have deleted its wire record.

Not adopted, or adopted differently:

- **`M5-B3` (an exchange that fails the Interface's own default signature should count as a contradiction):** declined. It is not a regression: the rule has worked this way since E4, and `docs/analysis-rules.md` says so. A default signature describes the usual response, so a 204 under an `allowed` default of 200 is not evidence against `allowed`, and `WASMS-A001` reports with high confidence. Verification leaves such an Observation unverified, and its report now names the signature that did not match.
- **`M5-B8` (sessions given before sign-in):** adopted, with one addition: when a recognised sign-in is sent with such a session, the earlier requests are Anonymous rather than Unattributed.
- **`M5-B7` (partly mappable requirements):** an alternative that combines a mappable and an unmappable scheme keeps the mappable one.
- **`M5-M4` item 1 (Accept should leave the changeset as Reject does):** declined. The accepted changeset stays open to show the result and offer Revert, and a Playwright test covers it.
- **`M5-M5` (redact secrets inside nested inputs):** declined. Evidence holds the same values as captured ([ADR 0022](../docs/decisions/0022-evidence-redaction-optional.md)), and Ryan does not want more redaction.
- **`M5-P1`, paging the document list:** only the diffs are deferred; the rows are cheap.

## Questions for Ryan (settled)

1. **Database:** SQLite, decided 2026-12-20.
2. **Folders after M5:** folder workspaces stay a full alternative to the store, editable in `wasms serve`. Built that way in S2.
3. **Review queue default:** changesets are applied at once; the queue holds those created as pending (`--pending`). Built that way in S2.
4. **Verification:** offline only; live replay is the orchestrator's and http-engine's job ([ADR 0026](../docs/decisions/0026-offline-verification-and-write-rules.md)).
5. **Test traffic:** a capture of `wasms-targets` shopfront (S4 fixtures).

Questions 2 to 5 took the recommended answers, and the code is built on them. They can be revisited.
