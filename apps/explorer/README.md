# WASMS Explorer

A static React application for browsing WASMS 0.6 models: a workbench with a Model Explorer, the active view and an Inspector, plus pages for managing applications and looking up terms.

**Live:** <https://ryarmst.github.io/Web-Application-Surface-Area-Specification/>, deployed from `main` by `.github/workflows/pages.yml` with the four example models built in.

The explorer is being rebuilt from a viewer into an editor in phases E0 to E5 ([notes/explorer-plan.md](../../notes/explorer-plan.md)). Phases E0 (foundations), E1 (core workbench) and E2 (authoring) are in place.

## What it does today

- **Applications** (`#/apps`): every application available to the page, with document, Interaction, State, Finding and exchange counts. Import an export folder or individual JSON files into this browser's storage (IndexedDB; nothing is uploaded), copy a bundled example to make an editable copy, rename and delete.
- **Workbench** (`#/app/<slug>/…`): three panes used by every view.
  - **Model** pane: three groupings. **Site map** nests Target Scope, Interface, `group` and path folders; **By type** groups Surface, Actors, Workflows, Data, Controls and Findings; **Review** lists unreviewed Interactions, unverified provenance and objects with validation results. Rows are virtualised and filterable.
  - **Surface:** a virtualised table of Interactions (one column per State, showing every distinct disposition) or of any other object type. Sort by any column, filter by column or free text, show, hide, reorder (drag a header) and resize columns, and save filters by name. Arrow keys or `j`/`k` move the selection; `Enter` or `e` opens the expanded view.
  - **Graph:** React Flow, laid out by ELK in a worker. **Overview** shows the Application with Target Scopes and Interfaces as frames; Interfaces open to show their Interactions as operation bars with one dot per State; Actors, Controls and Findings can be added. **Focus** (`f`, or double-click) shows an object's neighbourhood within one to three hops, referrers to the left and referenced objects to the right; objects with more than 30 links are drawn with a count instead of being followed. Hovering highlights an object's edges, names their fields and shows its main actions. Arrow keys move to the nearest linked object. Views can be saved by name. Zoomed far out, nodes draw as outlines.
  - **Matrix, Composer** and **Validator** (the former Lint panel).
  - **Inspector:** Summary, Relations (every reference to and from the object, from `Graph.edgesOf()` in `@wasms/core`), Validation, Evidence (exchanges load only when opened) and JSON.
  - Panes can be resized, collapsed to a rail (`[` and `]`), hidden, docked left, right or at the bottom, or opened in a second window that follows the selection. The active view can be split with a second view. The **Layout** menu holds the Triage, Explore and Review presets and resets. Layouts are kept per view in this browser.
- **Editing** (applications in this browser's storage; a bundled example shows **Edit a copy**):
  - **Quick edits** in the Inspector: name, description, safety, fuzzing, group, review status, disposition, Finding status and severity, and marking provenance verified. In the Surface Table, double-click a name, group, safety, review status or description cell (or press `F2`) to edit it in place.
  - **Bulk actions:** tick rows with the checkboxes, `Ctrl`-click, `Shift`-click for a range, `x` or `Ctrl+A`, then set review status, safety or fuzzing, set a group, add a tag, mark provenance verified or delete them.
  - **Expanded editor** (`e`): a form for every object type next to the object's JSON in CodeMirror, which marks schema errors where they occur. Switch between Form, Both and JSON. The forms include a reference picker, Shape editing with **Promote to standalone**, value sources for Observation inputs, and the **Criterion tester**, which runs a signature against a linked exchange or a pasted response and shows the value of each expression.
  - **Create** (`n`, or **New** in the top bar) any object type with its required fields, or a **Principal and State** together. **Raise Finding** from an Observation, an object or a validation result fills in the Finding.
  - **Delete** (`Delete`) lists what goes with the object (an Interface's Interactions, a State's Observations) and the references that will be removed or left broken.
  - **Quick capture** (`Shift+N`): paste a raw HTTP request or a cURL command, and optionally the response. The explorer finds the matching Interaction or scaffolds a new one with its parameters, proposes the disposition from the Interface's default signatures, records an Observation for the chosen State and stores the exchange as evidence.
  - **Compare evidence** between two Observations' exchanges: status, header and JSON field differences, with **Record** to write `fieldAccess` on both.
  - Every change is one step for **Undo** and **Redo** (`Ctrl+Z`, `Ctrl+Shift+Z`). **Save** (`Ctrl+S`) writes the changed documents to browser storage, and refuses while a changed document fails its schema. Detached windows show unsaved changes as they are made. **Export as zip** writes the export folder layout, with evidence.
- **Glossary** (`#/glossary`): object types, validator rules and registry terms generated from the spec, with the open application's instances of each type.
- **Status bar:** storage location, counts, validation results (run in a Web Worker) and unsaved changes.

The selection is part of the URL (`?sel=<id>`), so every state can be linked and switching views keeps the selected object. `g` followed by `s`, `g`, `m`, `c`, `v`, `l` or `a` switches view. The light theme is one click away in the top bar.

Every object has one list of actions: Inspect, Compose request, Copy as cURL, Focus in graph, Show in matrix, Open expanded view, Show in validator, Copy id and Copy JSON, with a few more by type. The list appears on right-click (or the `ContextMenu` key) in the table, the Model pane and the graph, in a table row's `⋯` menu, in the graph's hover toolbar and in the **command palette** (`Ctrl+K`, `⌘K` or `/`), which also switches views and finds any object by name, path or id.

The design rules (themes, type, colour meanings and contrast, density) are in [DESIGN.md](DESIGN.md).

## Code layout

| Folder | Contents |
| --- | --- |
| `src/actions/` | The shared action list, context menu, command palette and editing commands |
| `src/editors/` | Form fields, reference picker, Shape, value-source and Criterion editors, the object forms and the CodeMirror JSON editor (loaded on demand) |
| `src/dialogs/` | Create, delete, Principal and State, Finding and evidence-diff dialogs (loaded on demand) |
| `src/capture/` | Quick capture: request parsing (raw HTTP and cURL), matching and scaffolding |
| `src/model/` | Pure editing functions (changesets, delete planning, Shape promotion) and display helpers |
| `src/export/` | Zip export |
| `src/backends/` | `WorkspaceBackend` and its bundled (examples) and browser (IndexedDB) implementations |
| `src/store/` | The explorer store (Zustand) and the persisted pane layout |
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

`npm run dev` builds `@wasms/core` and `@wasms/rest-transformer`, then starts Vite. `npm run build` writes the static site to `apps/explorer/dist`; it uses a relative asset base, so it can be hosted under a GitHub Pages subpath.

Unit and component tests (Vitest, jsdom) run with the rest of the repository's tests:

```bash
npm test -w @wasms/explorer
```

The Playwright tests run against the production build and need the scale fixture (1,008 Interactions, about 4,900 objects), which is generated rather than checked in. The scale test logs load, table-scroll, edit, layout and graph-pan timings against the targets in the plan (F7):

```bash
npm run build && npm run scale-fixture -w @wasms/explorer && npm run e2e -w @wasms/explorer
```

Run `npx playwright install chromium` once before the first run.
