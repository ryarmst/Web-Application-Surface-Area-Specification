# @wasms/store

The model store from milestone M5 ([notes/m5-plan.md](../../notes/m5-plan.md)). It holds many applications in SQLite and records every write as a changeset, so each document has a revision history and any changeset can be reverted. JSON folders stay the interchange format ([ADR 0002](../../docs/decisions/0002-storage-and-interchange.md)): import and export are lossless for the current state.

Requires Node.js 22.13 or later. The store uses Node's built-in `node:sqlite`, so there is no native module to build.

## Layout

A store is a folder:

| Path | Holds |
| --- | --- |
| `store.sqlite` | applications, current documents, changesets and each document's changes, which document refers to which exchange, and store-wide settings such as explorer layouts |
| `evidence/<hex>.json` | exchanges, by hash, shared by every application that links them |
| `wire/<hex>.json` | wire records, by hash |
| `.gitignore` | keeps the store out of git; commit exported folders instead |

The CLI uses `--store <dir>`, then `$WASMS_STORE`, then `.wasms/store` in the current folder.

## From the command line

```bash
npx wasms store import examples/simple-spa          # creates the store and the application "simple-spa"
npx wasms store list
npx wasms store import examples/simple-spa --update  # brings it in line with the folder, as one changeset
npx wasms store log simple-spa                       # changesets, newest first
npx wasms store log simple-spa --doc st_01M8…        # one document's revisions
npx wasms store show chg_01MA…                       # what a changeset changed
npx wasms store revert chg_01MA…                     # undo it with a new changeset
npx wasms store export simple-spa out/simple-spa     # write the current state as a folder
npx wasms evidence purge --dry-run                   # what the retention policy would remove
npx wasms evidence purge --app simple-spa            # remove it
```

A revert counts as a person's edit: a language model's next change to what it restored waits for review ([ADR 0030](../../docs/decisions/0030-review-rule.md)).

`accept` and `reject` act on pending changesets, which `wasms import --pending` and code make.

`npx wasms serve` (or `wasms serve --store <dir> [--app <slug>]`) opens the store in the explorer: saves become changesets with source `explorer`, the Inspector shows each document's history, and the **Changes** view is the review queue for pending changesets ([apps/explorer/README.md](../../apps/explorer/README.md#editing-a-store-with-wasms-serve---store)).

## From code

```ts
import { SqliteStore, importFolder, exportFolder } from "@wasms/store";

const store = await SqliteStore.open(".wasms/store");
await importFolder(store, "examples/simple-spa");
const { changeset } = await store.apply("simple-spa", { put: [document], delete: [id] }, { source: "llm", actor: "model" }, { pending: true });
await store.acceptChangeset(changeset!.id);
await store.close();
```

- **`apply`** validates every document against its schema and writes all of them or none. Documents that match the current state are skipped, and a write that changes nothing records no changeset.
- **`{ expected }`** gives the documents as the caller last saw them, by id (null for one that did not exist). `apply` refuses with a `conflict` error when a document it would change is no longer the same. The explorer saves this way.
- **`{ dryRun: true }`** runs every check and writes nothing.
- **Pending changesets** wait in the review queue. When a document changed after the changeset was made, `acceptChangeset` keeps both changes if they are to different facts (the document itself, or one of its Observations). Otherwise it refuses and lists the conflicts. `{ force: true }` applies the changeset over those. `decideChangeset` accepts and rejects single documents and facts, and leaves the rest waiting. The id stays with what still waits, then with what was accepted; the other parts become changesets of their own, with the same author and message. A person's `edits` are saved after the proposal, as a changeset of theirs.
- **`revertChangeset`** restores what a changeset replaced: documents it created are deleted, and deleted ones come back. It refuses when a document has changed since, unless forced. The changeset that created the application cannot be reverted; delete the application instead.
- **The Application document** cannot be deleted, and an application holds exactly one.
- Each document keeps the path it was imported from, so a folder with its own layout exports unchanged.
- **`history(slug, id)`** lists a document's applied revisions, newest first, with each changeset's source, actor, tool, message and status (`reverted` once undone). **`documentAt(slug, id, revision)`** reads one revision (null for a deletion or revision 0).
- **`getSetting(name)` and `setSetting(name, value)`** keep store-wide JSON settings outside the model (store schema 3), as `.wasms/settings/` does for a folder workspace.
- **Provenance write rules** (`checkWriteRules`, [ADR 0026](../../docs/decisions/0026-offline-verification-and-write-rules.md)) apply to every document `apply`, `createApp` and `revertChangeset` write, by the changeset's source. An `llm` write is refused when a fact it creates or changes is verified, whether by its own flag or one it inherits, or when it adds to `corroboratedBy`. A `scan` write may verify facts recorded before it, but not facts it creates. `manual`, `explorer`, `cli` and `import` writes may set `verified`.
- **The review rule** ([ADR 0030](../../docs/decisions/0030-review-rule.md)) applies to `llm` writes. One that changes or deletes only facts that are verified or that a person wrote becomes pending without being asked, and the result lists them in `held`. Changing the request of an Interaction counts as changing its Observations, and a change that a person accepted counts as that person's. One that mixes these with other changes is refused with a `review` error, unless `pending` is set.
- **`verifyApp(store, slug, { dryRun?, pending?, meta? })`**, behind `wasms verify --app`, runs core's offline verification on the application's documents and stored exchanges, and writes what it marks as one changeset (source `cli`, tool `wasms verify`). According to the history, sources that a language model named do not corroborate anything, and neither do sources from before it changed what the fact says.

## Evidence and retention

Exchanges and wire records are files named by their hash, shared by every application that holds them. The database records which applications hold each one, and `evidence_links` records every reference to an exchange: the document, the JSON Pointer, the Observation (inside an Interaction) and whether it is an Observation's evidence entry (`sample`), a `provenance.evidence` entry or another reference. The links are rewritten for each document a write, accept or revert touches; a pending changeset's references are kept apart until it is accepted or rejected. `listEvidenceLinks(slug, hash?)` returns them.

`purgeEvidence({ app?, dryRun?, meta? })`, behind `wasms evidence purge`, applies the retention policy of [ADR 0006](../../docs/decisions/0006-evidence.md) to each Observation's evidence:

- **Kept:** the first and the latest exchange by `startedDateTime`; exchanges that mark a change of disposition; pinned exchanges (pinned on the exchange or on the evidence entry); exchanges a Finding refers to; exchanges a pending changeset refers to; and one representative of every other distinct exchange.
- **Dropped:** an exchange whose request (method, URL, body) and response (status, body) match a kept one in the same Observation. Headers are ignored, since dates, request ids and cookies differ on every request.
- **A change of disposition** shows across revisions, since an Observation has one disposition at a time. When a revision gives an Observation a new disposition, the exchanges that revision added mark the change, or the latest one it held if it added none. An evidence entry with `role: "disposition-change"` counts too. Other roles are labels only; the store works out first and latest itself.

Dropped references leave their Observation (its `evidence` and `provenance.evidence`) in one changeset; a dropped exchange that no Observation of the Interaction still samples also leaves the Interaction's other provenance lists. Then each application drops the exchanges nothing refers to (unless pinned) and the wire records no exchange it keeps refers to, and files that no application holds are deleted, including those left by `deleteApp`. Only Observation samples are ever unlinked: references from Findings, Controls, Technologies and other provenance keep their exchanges.

Body caps and static-body skipping are not applied here: they belong to ingest (`toExchange` in `@wasms/core`), before the exchange is hashed. Trimming a stored exchange would change its hash and break every reference to it, so `putExchange` stores an exchange as it is given.

The `Store` interface in `src/types.ts` has no SQLite-specific parts, so a Postgres store could implement it later and run the same tests. The retention policy itself is in `src/retention.ts`, apart from the database.
