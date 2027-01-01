# WASMS Explorer

A React application for browsing and editing WASMS 0.6 models: a workbench with a Model Explorer, the active view and an Inspector, plus pages for managing applications and looking up terms. It runs as a static site, keeping edits in the browser, or under `wasms serve`, which saves them to model folders on disk.

**Live:** <https://ryarmst.github.io/Web-Application-Surface-Area-Specification/>, deployed from `main` by `.github/workflows/pages.yml` with the four example models built in.

The explorer was rebuilt from a viewer into an editor in phases E0 to E5 ([notes/archive/explorer-plan.md](../../notes/archive/explorer-plan.md), which also records where the build differs from the plan): E0 (foundations), E1 (core workbench), E2 (authoring), E3 (local server), E4 (analysis, matrix and composer) and E5 (Glossary, lenses and graph views).

## What it does today

- **Applications** (`#/apps`): every application available to the page, with document, Interaction, State, Finding and exchange counts. Import an exported zip, an export folder or individual JSON files; a zip or folder may hold several applications. **Export** downloads one application as a zip, and **Export all** downloads every application except the templates as one zip, a folder for each. Exports include captured evidence. Copy an application to make an editable copy, rename and delete. On the hosted site these are kept in this browser's storage (IndexedDB; nothing is uploaded); under `wasms serve` they are folders in the workspace (see below).
- **Workbench** (`#/app/<slug>/…`): three panes used by every view.
  - **Model** pane: three groupings. **Site map** nests Target Scope, Interface, `group` and path folders; **By type** groups Surface, Actors, Workflows, Data, Controls, Technologies, Findings and Engagements; **Review** lists unverified provenance and objects with validation results. Rows are virtualised and filterable.
  - **Surface:** a virtualised table of Interactions (one column per State, showing every distinct disposition) or of any other object type. Sort by any column, filter by column or free text, show, hide, reorder (drag a header) and resize columns, and save filters by name. Arrow keys or `j`/`k` move the selection; `Enter` or `e` opens the expanded view. **What it does** shows an Interaction's operation ("read Order (instance)"). An `outbound` tag marks a request that the application sends, and a red `!` in a State's column marks Observations that contradict the intended access.
  - **Graph:** React Flow, laid out by ELK in a worker. Lines are routed around objects, and never cross one they do not join. Objects of one type are gathered in a titled frame. **Overview** shows the Application with Target Scopes and Interfaces as frames; Interfaces open to show their Interactions as operation bars with one dot per State; Actors, Controls and Findings can be added. **Focus** (`f`, or double-click) shows an object's neighbourhood within one to three hops, referrers to the left and referenced objects to the right; objects with more than 30 links are drawn with a count instead of being followed. Hovering highlights an object's edges, names their fields and shows its main actions. Arrow keys move to the nearest linked object. Views can be saved by name. Zoomed far out, nodes draw as outlines.
    - Three more modes draw one object. **Sequence** shows a Workflow's steps in order, with the outputs that pass between them. **Auth chain** follows a State from its Principal and login Workflow to the `$session` values, the requests that send them, the Auth Scheme and its session check, and the refresh Workflow, and marks the links that are missing. **Data flow** shows, for one Shape, the Interactions that return it and those that send it. `Escape` returns from any of them to the overview.
    - **Lenses** colour the overview without changing it: **Authorization** (each Interaction's disposition for one State), **Workflow** (one Workflow's Interactions), **Validation**, **Provenance** and, when the application has an Engagement, **Scope**. Each lens has a legend, and collapsed Interfaces show a summary count.
    - **Filter Interactions** in Overview and Focus is the Surface Table's Interaction filter: text typed in either view, and the table's column and saved filters, apply in both. Interactions it leaves out fade, and closed Interfaces count their matches.
    - **Export drawing** downloads the current graph as SVG or PNG, in the current theme.
  - **Workflows:** the Workflow editor. A Workflow is drawn as blocks in running order, each with a port for every value it takes and gives, and lines from outputs to the inputs they fill; no line crosses a block. In an editable application, click an Interaction or **Computation** to add it as a step or drag it into place, drag a block to reorder it, and draw a line from an output to an input to connect them (`Delete` removes the selected line or step). The settings below the canvas do the same without dragging, and also take typed values and expressions. A value read from a step that runs later is marked. **What happens next** in a step's settings says what counts as success and, for success and for failure, holds IF rules with an "otherwise": go to a step, end, retry or run another Workflow. Branches are drawn above the blocks, from the rule to the step it goes to; draw one from **New branch** to add it. A **Computation** changes a value between steps: extract, replace, add, encode, decode, hash, sign or generate; its result can be connected to any later step. A computed value inside a single input is kept, and edited in the Workflow's own form. Nothing is run or sent.
  - **Matrix:** Interactions × States with every disposition, `unauthenticated` included. Filter by Interface and group, or show gaps only. Choose an **Engagement** to grey out what it leaves out and stop counting it as untested; the choice also applies to Surface and Graph and is remembered per application. The first 200 rows are shown, with **Show more** for the rest. In an editable application, an untested cell opens **Add Observation** for that Interaction and State; an observed cell selects its Observation. Right-click a cell or row for its actions. Where an Interaction has intended-access rules, each cell shows what they mean for the State ("intended: allowed, own objects"). A cell whose Observations say otherwise is marked with a red `!`, and its tooltip says how; it selects the Observation that contradicts. **Contradictions only** keeps the rows that have one. The comparison is `accessMismatches` of `@wasms/core`, the one behind `wasms matrix` and `WASMS-A017`.
  - **Composer:** starts empty, with a list of the Interactions and Observations saved to it by **Send to Composer** (right-click one in any view). The list is kept per application with the layout settings. Each item has a number (`#1`), the same object can be sent several times, and every item keeps its own State, plus typed values until the page reloads. The open one is built as a request for a chosen Observation and State, with test values for runtime expressions and parameter overrides. `@wasms/materialize` builds the request, including the value of a `discriminator`, which can be changed like any parameter. **Copy raw HTTP** and **Copy as cURL**. Nothing is sent.
  - **Validator** (the former Lint panel): lint results in Structure, Completeness and Scan readiness, and [analysis results](../../docs/analysis-rules.md) in Analysis, each with its confidence. Filter by rule or text, and group by rule or object. Analysis results offer quick fixes where a rule names one (**Raise IDOR Finding**, **Add Observation**, **Mark out of scope**), **Focus in graph** and **Suppress** with a reason (a whole group at once when grouped). **Show suppressed** lists accepted results with their reasons, to unsuppress them. The evidence rules (`WASMS-A001`, `WASMS-A013`) run on **Check evidence**, since they load every exchange that an Observation links. The first 200 results are shown, with **Show more** for the rest, and the status bar counts the analysis results that are not suppressed.
  - **Inspector:** Summary, Relations (every reference to and from the object, from `Graph.edgesOf()` in `@wasms/core`), Validation, Evidence (exchanges load only when opened) and JSON.
  - Panes can be resized, collapsed to a rail (`[` and `]`), hidden, docked left, right or at the bottom, or opened in a second window that follows the selection. The active view can be split with a second view. The **Layout** menu holds the Triage, Explore and Validate presets and resets. Layouts are kept per view, with saved filters and graph views, in this browser or, under `wasms serve`, in the workspace's `.wasms/settings/explorer-layout.json`. In a window narrower than 1,200 pixels the Inspector starts as a rail, until you open it.
- **Editing** (applications in browser storage or a `wasms serve` workspace; the bundled examples are marked **Template**, and **Switch to Edit Mode** opens your own copy of one):
  - **Quick edits** in the Inspector: name, description, safety, fuzzing, group, disposition, Finding status and severity, and marking provenance verified. In the Surface Table, double-click a name, group, safety or description cell (or press `F2`) to edit it in place.
  - **Bulk actions:** tick rows with the checkboxes, `Ctrl`-click, `Shift`-click for a range, `x` or `Ctrl+A`, then set safety or fuzzing, set a group, add a tag, mark provenance verified or delete them.
  - **Expanded editor** (`e`): a form for every object type next to the object's JSON in CodeMirror, which marks schema errors where they occur. Switch between Form, Both and JSON. An Interaction's form has its request, **Operation** (action, Entity and scope), **Direction** (with **Triggered by** for an outbound one), **Intended access** (rules for a Role, anyone or everyone signed in; a rule is saved once it says who it is about, and one with provenance of its own shows who wrote it) and its parameters, each with a **Default**: a literal, an expression or a role-relative value. A default of another kind is shown as JSON and kept. An Interface's form offers **Transport** where its protocol lists more than one. A method can be any token, and a parameter location or a Shape Kind can be a custom `x-` name. A form changes the member it names and keeps every other, including members it has no field for. The forms include a reference picker, Shape editing with **Promote to standalone**, value sources for Observation inputs, and the **Criterion tester**, which runs a signature against a linked exchange or a pasted response and shows the value of each expression.
  - **Create** (`n`, or **New** in the top bar) any object type with its required fields, or a **Principal and State** together. **Raise Finding** from an Observation, an object or a validation result fills in the Finding. **Record Technology** from an Interaction or Observation notes the product it gave away, with its evidence; a product already recorded gets the new sighting instead of a second object.
  - **Delete** (`Delete`) lists what goes with the object (an Interface's Interactions, a State's Observations) and the references that will be removed or left broken.
  - **Quick capture** (`Shift+N`): paste a raw HTTP request or a cURL command, and optionally the response. The explorer finds the matching Interaction or scaffolds a new one with its parameters, proposes the disposition from the Interface's default signatures, records an Observation for the chosen State and stores the exchange as evidence.
  - **Compare evidence** between two Observations' exchanges: status, header and JSON field differences, with **Record** to write `fieldAccess` on both.
  - Every change is one step for **Undo** and **Redo** (`Ctrl+Z`, `Ctrl+Shift+Z`). **Save** (`Ctrl+S`) writes the changed documents to browser storage or to their files, and refuses while a changed document fails its schema. Detached windows show unsaved changes as they are made. **Export as zip** writes the export folder layout, with evidence and suppressions.
- **Review** (`g r`) lists facts in the model that no person has looked at, one card per document, with the traffic each came from. The tab shows the number of open questions.
  - **Needs a person** holds questions, traffic that the model does not explain, failed mapping checks (`WASMS-M002` to `M007`), and facts whose source was unsure. **All unreviewed** has the rest. Nothing waits for a review: an unreviewed fact is used like any other.
  - **Accept** (`a`) says that the whole card is correct as it is, its questions included. **Edit** opens the form in the card. **Comment** (`c`), for the card or for one result, sends it back for a language model to change; the answer to a question is sent the same way. Tick cards (`x`) to accept several. `j` and `k` move between cards.
  - **Sent back** and **Accepted** list what was decided, where it can be withdrawn. Decisions are edits, so they can be undone, and agents see them once they are saved.
  - Up to 500 exchanges are compared with the model when the view opens. Above that, **Compare with … exchanges** does it.
- **Glossary** (`#/glossary`): an overview introduces the model, its uses and every object type with its icon. **Rules** and **Vocabulary** open pages of their own, searched and filtered by group. It covers concepts (dispositions, signatures, provenance, sessions, value sources and others, from [docs/glossary.json](../../docs/glossary.json)); object types with their fields and what refers to them, from the schemas; every lint and analysis rule with its details; and every registry term. Each entry lists the open application's instances (its States, the Shapes with a semantic, a rule's results). Hovering an Inspector field label, a disposition, a level, severity or confidence badge, or a Validator rule id shows its definition, with a link to the entry.
- **Status bar:** storage location, counts, validation results (run in a Web Worker) and unsaved changes.

The selection is part of the URL (`?sel=<id>`), so every state can be linked and switching views keeps the selected object. `g` followed by `s`, `g`, `w`, `m`, `c`, `v`, `r`, `l` or `a` switches view. The light theme is one click away in the top bar.

Every object has one list of actions: Inspect, Send to Composer, Copy as cURL, Focus in graph, Show in matrix, Open expanded view, Show in validator, Copy id and Copy JSON, with a few more by type (**Trace auth chain** for a State or Auth Scheme, **Open in Workflows** and **Show as sequence** for a Workflow, **Show data flow** for a Shape, **Show its Interactions in the table** for a Technology). The list appears on right-click (or the `ContextMenu` key) in the table, the Model pane and the graph, in a table row's `⋯` menu, in the graph's hover toolbar and in the **command palette** (`Ctrl+K`, `⌘K` or `/`), which also switches views and finds any object by name, path or id.

The design rules (themes, type, colour meanings and contrast, density) are in [DESIGN.md](DESIGN.md).

## Editing model folders with `wasms serve`

`wasms serve` (in `@wasms/cli`) serves the built explorer over a workspace folder, so edits are saved to the model's JSON files:

```bash
npm run build
npx wasms serve <workspace> [--port <n>] [--ui <dir>] [--editor <command>]
```

`<workspace>` is either a folder of application folders, each in the export layout (`application.json` and one folder per object type), or a single application folder. The port defaults to 4317. `--ui` points at a built explorer other than this repository's `apps/explorer/dist`. `--editor` sets the command for **Open file in editor** (see below). Flags also take the form `--port=4318`.

The server prints an address with a one-time sign-in token after `#auth=`. Open it in your browser. The explorer exchanges the token for a session cookie and removes it from the address bar. Reloading keeps you signed in until the server stops. Opening the server without the token shows a "Not signed in" page, and the token cannot be used a second time.

Under the server:

- **Applications** are the workspace's folders. Importing or copying an application creates a folder. **Delete** moves the folder to `.wasms/trash/` rather than deleting it. **Open folder** opens it in your editor. When the workspace is a single application folder, the explorer opens it directly and offers no import, copy or delete, and the bundled examples are not listed.
- **Save** writes each changed document to its file (a temporary file, then a rename), and deletes the files of deleted documents. The server checks every document against its schema and refuses the save if one fails. `index.md` is regenerated after each save.
- **Files changed by other programs** (an IDE, `git checkout`) reload in the explorer within a moment; only the changed files are read again. Unsaved edits are kept. If a document you are editing also changed on disk, the status bar says so and your version stays. Saving then shows both versions and writes nothing until you choose **Save anyway** or **Use the other version**. The server checks this again when it saves, so a second tab cannot overwrite the first one's save unnoticed. A file that is not valid JSON (saved halfway through an edit, say) keeps its last readable version in the explorer, and the status bar counts it as unreadable until it is fixed. If the server stops or restarts, the status bar says so.
- **Open file in editor**, in every object's action list, runs the `--editor` command, `$WASMS_EDITOR` or `$EDITOR` with the file's path, for example `WASMS_EDITOR="code --goto"`. Without any of them, the browser opens a `vscode://file/…` link.
- **Layouts**, saved filters and graph views are kept in `.wasms/settings/explorer-layout.json` in the workspace.
- **Suppressions** of analysis results are written to `<application>/.wasms/suppressions.json`, where `wasms analyze` reads them. They are meant to be committed with the model, and the explorer reads them again when another program changes the file.
- The server adds a `.gitignore` to `.wasms/settings/` and `.wasms/trash/` when it creates them, so a workspace kept in git stays clean. Delete it from `settings/` to share layouts through the repository.
- The bundled examples are listed after the workspace's applications, read-only, unless a workspace folder has the same name. With no application opened before, the explorer opens the workspace's first application.

The server listens on 127.0.0.1 only and refuses requests whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>`, which blocks DNS-rebinding attacks. Requests that change anything must also carry this server's `Origin`. Every API call needs the session cookie (`HttpOnly`, `SameSite=Strict`). Writes and deletes are refused when a symbolic link would take them outside the workspace.

## Editing a store with `wasms serve --store`

A WASMS store ([packages/store](../../packages/store/README.md)) keeps every application's history. `wasms serve` serves one as well as, or instead of, a workspace folder:

```bash
npx wasms serve                         # the store: $WASMS_STORE, then .wasms/store
npx wasms serve --store <dir> [--app <slug>]...
npx wasms serve <workspace> --store <dir>   # folders and a store side by side
```

`--app` (repeatable) serves only those applications; the explorer then cannot create or delete applications in the store. `--actor <name>` sets who the changesets name (default: the user running the server). Sign-in and the security rules are as for folders.

Store applications are listed as **Store** and work like folder applications, with these differences:

- **Save** writes every changed and deleted document as one changeset with source `explorer`, named by the edits it holds ("Set safety; Rename"). Documents that do not match their schema are refused as for folders, and nothing is written. Newer versions are not overwritten, as for folders.
- **History**, a tab in the Inspector, lists the selected document's revisions (an Observation shows its Interaction's): who made each, from which source and tool, when and why. A revision shows its changes against the one before, or its content. **Revert changeset** undoes the revision's whole changeset as a new changeset; if a document changed since, the explorer lists the conflict and offers to revert anyway.
- **Changes**, a view tab with the number waiting, is the review queue. Saves in the explorer are applied at once; changesets made as pending (`wasms import --pending`) and changes by a language model to verified or hand-written facts wait here.
  - A changeset starts with what it does ("New: 18 Interactions, 64 Observations"). Below that is a line for each document, with who got what or what differs. In one with more than 12 documents, the other types take one line each until opened, and what only gained evidence is folded away. An opened line shows every difference, the traffic and, on request, the JSON.
  - Each document can be accepted (✓) or rejected (✕), and so can each Observation in an Interaction. **Edit** opens the form on the proposed object, and accepts it as edited. These marks write nothing until **Accept the rest**, **Reject the rest** or **Apply … decisions**, which leaves everything else waiting. They last as long as the browser tab. An edit is saved as a changeset of your own, after the proposal.
  - Keys: `j` and `k` move, `a` accepts, `r` rejects, `o` opens or closes.
  - A document that changed since keeps both changes, unless they are to the same thing (the object itself, or the same Observation): that is marked as a conflict. Accepting over a conflict needs **Accept anyway**.
  - **All** lists every changeset, and applied ones can be reverted.
- **Writes by other programs** (`wasms import`, `wasms store`, another server) are noticed within a second: the application reloads, keeping unsaved edits, and the history and queue read again.
- **Delete** exports the application's current state to `<store>/trash/<slug>-<time>/` (import it again with `wasms store import`) and then deletes it with its history.
- **Layouts** are kept in the store's `settings` table when no workspace folder is served; with one, they stay in its `.wasms/settings/`.
- There is no **Open file in editor**: documents live in the database.

## Code layout

| Folder | Contents |
| --- | --- |
| `src/actions/` | The shared action list, context menu, command palette and editing commands |
| `src/editors/` | Form fields, reference picker, Shape, value-source and Criterion editors, the object forms and the CodeMirror JSON editor (loaded on demand) |
| `src/dialogs/` | Create, delete, Principal and State, Finding and evidence-diff dialogs (loaded on demand) |
| `src/capture/` | Quick capture: request parsing (raw HTTP and cURL), matching and scaffolding |
| `src/model/` | Pure editing functions (changesets, delete planning, Shape promotion) and display helpers |
| `src/export/` | Zip export |
| `src/backends/` | `WorkspaceBackend` and its bundled (examples), browser (IndexedDB), server (`wasms serve` folders) and store (`wasms serve --store`) implementations, and sign-in |
| `src/store/` | The explorer store (Zustand), the persisted pane layout and where it is stored |
| `src/validation/` | The validation worker, its main-thread client and the shared engine |
| `src/shell/` | Top bar, status bar, panes, popout windows |
| `src/panes/` | Model Explorer and Inspector |
| `src/views/` | One folder per view or page |
| `src/design/` | Tokens, base styles, fonts and object-type metadata |
| `fixtures/` | The scale fixture generator |
| `e2e/` | Playwright tests |

## Running and testing

From the repository root:

```bash
npm install
npm run dev
```

`npm run dev` builds `@wasms/core` and `@wasms/materialize`, then starts Vite. `npm run build` writes the static site to `apps/explorer/dist`; it uses a relative asset base, so it can be hosted under a GitHub Pages subpath.

Unit and component tests (Vitest, jsdom) run with the rest of the repository's tests:

```bash
npm test -w @wasms/explorer
```

The Playwright tests run against the production build (`e2e/serve.spec.ts` starts `wasms serve` from the built CLI) and need the scale fixture (1,008 Interactions, about 4,900 objects), which is generated rather than checked in. The scale test logs load, table-scroll, edit, layout and graph-pan timings against the targets in the plan (F7). It runs alone, after the other tests, because a test beside it would take the processor from it. To run only it, use `npx playwright test --project=speed --no-deps`. All of them:

```bash
npm run build && npm run scale-fixture -w @wasms/explorer && npm run e2e -w @wasms/explorer
```

Run `npx playwright install chromium` once before the first run.
