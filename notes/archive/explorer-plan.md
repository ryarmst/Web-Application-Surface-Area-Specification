# Explorer plan: from viewer to workbench

Status: **complete**. Revision 2, 2026-12-18. Decisions D1–D8 accepted; layout, visual direction and node design decided (Section 2). Phases E0 to E5 were built on branch `explorer-workbench` on 2026-12-19 and 2026-12-20, followed by the graph filter shared with the Surface Table, and merged into `main` on 2026-12-20. This file is kept as the design record for the explorer; the lists below say where the build differs from the plan. E1 draws edges as curves between nodes rather than along ELK's routes. E2 differs from the plan in these ways:

- The graph filters shared with the Surface Table, moved from E1 to E2, were built after E5: the Surface Table's Interaction filter (free text, column filters and saved filters) is one filter per application, kept for the session. The graph's Overview and Focus have a box for its text; Interactions it leaves out fade, and closed Interfaces count their matches. Views of one object ignore it.
- Quick capture opens with `Shift+N`, not `⌘⇧N`, because browsers reserve `Ctrl+Shift+N`.
- Captured exchanges are stored as soon as the capture is made (they are content-addressed). Undoing a capture leaves an exchange that nothing refers to.
- Saving is refused while any changed document fails its schema; the save reports which.
- The Model Explorer has no create entry point; objects are created from the top bar, the command palette, `n` and per-object actions.
- To meet the F7 edit target (50 ms) at scale, `@wasms/core`'s `Graph` caches its per-type lists and can reuse an earlier graph's per-document references (`new Graph(docs, { reuse })`), and the explorer compiles the schemas in idle time after opening an application. An edit on the scale fixture shows in about 30 ms.
- After Gemini's E2 review: the expanded editor opens on the form, with the Inspector as a rail (JSON and Both are one click away). Detached pane windows share a channel only with the window that opened them; their Undo, Redo and Save run in that window, which keeps the one edit history; a reloaded main window stops syncing with panes it opened before. Bulk actions apply only to ticked rows the current filter shows.

E3 differs from the plan in these ways:

- A save's response carries no lint findings (F4). The explorer's validation worker already lints every change, so the server only checks schemas, and refuses the whole save if any document fails.
- Layouts are kept in `.wasms/settings/explorer-layout.json`, not `.wasms/layouts/` (D8). Graph positions come from ELK on every load, so there are no hand-placed positions to store. The file holds the whole persisted layout store: pane layouts, table settings, saved filters and saved graph views.
- Deleting an application moves its folder to `.wasms/trash/`. A workspace that is one application folder cannot create or delete applications.
- The server watches each type folder separately, because Linux's recursive `fs.watch` loses track of files replaced by rename. It recognises its own writes by their content, so a change made in an editor straight after a save is still reported.
- A document is written back to the path it was loaded from, which may differ from its export path. The server also checks that a stored exchange's hash matches its entry.
- Under the server, the bundled examples are listed after the workspace's applications, read-only, so they can be copied in; a workspace folder with the same slug hides the example.
- The sign-in page signs in when the printed address is pasted into the same tab, which changes only the hash and does not reload the page.
- After Gemini's E3 review:
  - A change on disk reloads only the files the watcher reported.
  - A file with a JSON syntax error keeps its last readable version, and the status bar counts unreadable files.
  - Evidence deleted on disk is dropped.
  - Writes and deletes refuse symbolic links that leave the workspace.
  - Under the server, the explorer opens the workspace's own application first. A single-application server lists no examples and offers no copy, import or delete.
  - `.wasms/settings/` and `.wasms/trash/` get their own `.gitignore`, but `.wasms/` as a whole does not, so the suppressions file (D6) can be committed.
  - Not adopted: storing pane layouts in localStorage again (this phase asks for them on disk), and removing detached windows or other E2 features.

E4 differs from the plan in these ways:

- Suppressions (D6) are kept per application, in `<application>/.wasms/suppressions.json`, not in one workspace file. A model folder then carries its own suppressions when it is copied, committed or analysed on its own with `wasms analyze`. When the server holds one application, this is the workspace file D6 describes. In browser storage they sit in the settings store under the application's slug, and the bundled examples cannot record any. Zip exports include them.
- The validation worker runs the analysis rules that need only the model, after every edit (about 25 ms on the scale fixture, against 70 ms for lint). A001 and A013 load every exchange that an Observation links, so they run when **Check evidence** is chosen, and the Validator says when the model has changed since. Without exchanges they do not run at all.
- A001 judges an exchange by the Observation's own signature when it has one, and by the Interface's default signatures only when it has none. An Observation's signature can say a 404 means `denied`, which the Interface's defaults would read as `not-found`.
- A006 and A016 leave out sign-in and sign-out Interactions (an Observation with an `authenticate` or `deauthenticate` outcome) as well as those in authentication Workflows. A011 does not report a session without a refresh Workflow when a login Workflow establishes it, since running that again renews the session. A016 looks for an anti-CSRF companion token on the Auth Scheme or a `csrf-protection` Finding, not for CSRF-token parameters.
- A001 also judges an Observation of a State without an Auth Scheme (Anonymous) by the Interface's Auth Schemes. A016 counts only a companion token with `purpose` `csrf` or no purpose as CSRF protection.
- The Validator and the matrix mount their first 200 rows and offer **Show more** and **Show all**: on the scale fixture, mounting every row took about a second for each view and for each filter change.
- `wasms serve` reports changes to `.wasms/suppressions.json` made by other programs, and the explorer reads the suppressions again.
- On the four examples, analysis reports only the two state-changing Acme Store Interactions without a negative test (A006).
- The Validator's level and group filters are one control (All, Structure, Completeness, Scan readiness, Analysis). Completeness and scan readiness stay separate groups, as the lint levels are.
- The composer's GraphQL and SOAP requests show where each parameter goes (for example `body › json`) and list values that remain for run time. **Copy as cURL** copies the request built from the model, not edits made to the raw text. The per-object "Copy as cURL" action now covers GraphQL and SOAP too. REST and document requests stay on `@wasms/rest-transformer`: `@wasms/materialize` builds the same requests, but writes JSON bodies on one line and unresolved values without braces, which reads worse in the editable raw request. A `doNotFuzz` parameter can still be given a value in the composer.

E5 differs from the plan in these ways:

- The auth chain, the Workflow sequence and data flow are graph modes beside Overview and Focus (`chain=`, `seq=` and `flow=` in the route), each drawn for one State, Workflow or Shape. The plan's lens list also named them, but they replace the drawing rather than colour it. The lenses that colour the overview are authorization (as one State), workflow (one Workflow's Interactions), validation, provenance and review.
- The auth chain marks what is missing: a `$session` name the login Workflow does not output, a session identifier the State never sends (from A011), and a session that expires with no way to renew it.
- These one-object views keep a readable zoom and start at the drawing's left end, rather than shrinking to fit the window; the minimap shows the rest.
- SVG and PNG export draw the current graph from its laid-out positions in the current theme's colours. PNG is drawn at twice the size, within the browser's canvas limits.
- Glossary concepts are in `docs/glossary.json`. Rule entries take their details from the tables in `docs/lint-rules.md` and `docs/analysis-rules.md`, and a test checks that every rule has a row. A concept can name its values (dispositions, provenance origins, readiness levels), and a hover term can point at one of them (`concept.disposition#denied`) or at one field of a type (`field.state.authSchemeRef`).
- Hover definitions are on Inspector field labels, disposition marks (except the compact ones in the matrix and graph), lint level, severity and confidence badges, and Validator and Inspector rule ids. They show after a short delay or on keyboard focus.
- After Gemini's E5 review:
  - Glossary references follow definitions in other schema files, so an Interaction lists its Observations' references and Workflows appear among what refers to it. A Finding's targets are shown as any object. A Shape lists the fields every kind shares. A reference field with no description of its own says what it points at.
  - The Validator, the status bar, the validation lens and the Glossary count the same analysis results: suppressed results are left out, and evidence-check results are included. A Glossary link to a rule's results opens the Validator filtered to that rule.
  - In a sequence, one edge names every value a step passes to another, and replaces the order edge between neighbours. In data flow, an Interaction that both returns and sends the Shape is drawn on both sides. In the auth chain, a login Workflow that is also the refresh Workflow is drawn twice, a refresh Workflow that does not resolve is marked, and every missing link is joined to the chain.
  - Arrow keys move between nodes that stand for an object and select that object, never a drawing's own node id. `Escape` leaves every mode, not only Focus. A mode with nothing to show is disabled.
  - Exported dots take the on-screen colour, open frames keep their lens colour, and a failed PNG export says so.
  - Not adopted: splitting `base.css` by area, which is left for after the merge.

This plan answers Ryan's walkthrough of the explorer on 2026-12-18 and folds in milestone M7 ("Explorer becomes the editor, with an API server") from [plan-0.6.md](../plan-0.6.md). Revision 2 adopts most of Gemini's review (`gemini/explorer-plan-review.md`, kept outside the repository); Section 11 records what was taken, changed or left out.

## 1. Issues raised and their causes

| # | Area | Issue | Cause in the current code |
| --- | --- | --- | --- |
| 1 | Top bar | Application management needs its own page; the load button should leave the top bar. | There is no persistence layer, so "applications" are only the four bundled examples plus whatever files were last loaded. |
| 2 | Graph | Not responsive or interactive like a modern diagram tool. | `GraphView` draws a fixed SVG `viewBox` with hard-coded coordinates (`buildDiagram` in `model.ts`). There is no pan, zoom, drag, minimap or layout engine. |
| 3 | Graph | Selecting an object should show all its links; today the view is one level deep. | Only the containment chain (Application → Target Scope → Interface → Interaction) is drawn, and States float unconnected. References such as `stateRef`, `interactionRef`, `targetRefs`, `controlRef`, `establishedBy`, `owns` and `shapeRef` are never drawn. Only 6 of the 15 object types appear. |
| 4 | Graph | Consider a custom high-performance renderer (for example WebAssembly). | Assessed in Section 5.1: not justified. |
| 5 | Graph | The raw object viewer needs curated views, inline editing or an editor screen, and a way to open the file in an editor. | The detail panel prints `JSON.stringify` of the object. The app is read-only and does not know file paths. |
| 6 | Graph | Object types are hard to tell apart. | Every node is the same 180×68 white rectangle; only the border colour differs. |
| 7 | Graph | Needs actions on nodes (context menu, hover buttons). | One action exists: "Compose request" for REST and document Interactions. |
| 8 | Graph | Features that support core user workflows. | Sections 4, 5.5 and 6. |
| 9 | Matrix | Keep; improvements later. | Small additions only (Section 8). |
| 10 | Composer | To be evaluated later. | Gains GraphQL and SOAP through `@wasms/materialize` (Section 8). |
| 11 | Lint | Rename to Validator; add rules for other likely problems. | Section 7. |
| 12 | Tutorial | Replace with a dynamic glossary. | Section 9. |

Two structural problems sit underneath several of these:

- **`App.tsx` is a single 560-line component** with every view, local `useState` for view state, and no URL routing.
- **The explorer cannot write anything.** M5's SQLite store does not exist yet; Section 3 adds a local server over the existing folder format that M5 can later replace.

## 2. Decisions

| # | Decision | Outcome |
| --- | --- | --- |
| D1 | Where edits are saved | A local server, `wasms serve <workspace>`, over the existing folder export. |
| D2 | The hosted GitHub Pages build | Edits kept in the browser (IndexedDB), exported as a zip. |
| D3 | Graph library | React Flow (`@xyflow/react`) with ELK (`elkjs`) layout in a Web Worker. No custom WebAssembly renderer. |
| D4 | Raw JSON editor | CodeMirror 6. |
| D5 | Analysis rules | In `@wasms/core` as `analyzeGraph()` (`WASMS-A0nn`), with `wasms analyze` and `docs/analysis-rules.md`. |
| D6 | Suppressing analysis results | A workspace file, `.wasms/suppressions.json`, outside the model. |
| D7 | Glossary content | Generated from schemas and registries, plus hand-written concept entries in `docs/glossary.json`. |
| D8 | Graph layouts | Kept outside the model: browser storage for the Pages build, `.wasms/layouts/` for the local server. |
| D9 | Main workspace | A **Surface Table** and a persistent **Model Explorer** sidebar alongside the graph, in a three-pane layout used by every view. Panes are customisable (Section 4.1). |
| D10 | Visual direction | **Dark-first "instrument" style** with a light toggle, defined in `apps/explorer/DESIGN.md` before any view is built (Section 10). |
| D11 | Graph node design | **Five shape families** with a type icon and label inside each (Section 5.2). |

## 3. Foundations

**F1. Split and route the app.** One module per view (`views/surface`, `views/graph`, `views/matrix`, `views/composer`, `views/validator`, `views/glossary`, `views/apps`, `views/object`) and shared panes (`panes/explorer`, `panes/inspector`). Hash-based routing so the Pages build needs no server rewrites:

```text
#/apps                                        application management
#/app/<slug>/surface?filter=…                 surface table
#/app/<slug>/graph?focus=<id>&depth=2         graph
#/app/<slug>/object/<id>                      expanded editor
#/app/<slug>/matrix
#/app/<slug>/composer/<interactionId>/<observationId>
#/app/<slug>/validator?group=…&rule=…
#/glossary/<term>
```

Selection is part of the URL (`&sel=<id>`), so switching views keeps the selected object and every state is linkable.

**F2. Shared state and incremental validation.** One store (Zustand) holds documents, the derived `Graph`, selection, unsaved changes and validation results. Validation runs in a Web Worker that keeps its own copy of the documents. An edit sends only a delta (`{upsert, remove}`), debounced about 250 ms, and the worker re-runs lint and analysis. The edited document is also checked at once on the main thread with `validateDocument` (a few milliseconds), so field errors appear while typing.

**F3. Workspace backends.** One `WorkspaceBackend` interface:

- Applications: `listApps`, `loadApp`, `createApp`, `renameApp`, `deleteApp`, `exportApp`.
- Documents: `saveDocuments`, `deleteDocuments`.
- Evidence, loaded only when needed: `listEvidence`, `getExchange(hash)`, `saveExchange(exchange)`, `getWire(wireRef)`. Exchange bodies are never held in the store until a view opens them.
- Optional: `openInEditor(path)`, `watch()` for external changes.

Three implementations: `BundledBackend` (examples, read-only), `BrowserBackend` (IndexedDB, D2), `ServerBackend` (`wasms serve`, D1).

**F4. `wasms serve`** in `@wasms/cli`:

- Serves the built explorer and a JSON API over a workspace folder holding one folder per application, in the existing export layout.
- Validates every write with `validateDocument` and rejects schema-invalid documents. Lint findings return with the response but do not block saving.
- Writes atomically (temp file, then rename). Reports external changes through Server-Sent Events, so files edited in an IDE reload in the explorer.
- **Access control:**
  - Listens on `127.0.0.1` only.
  - Prints a URL carrying a one-time token in the *fragment* (`#auth=<token>`), which browsers never send to servers or in `Referer` headers. The explorer exchanges it once (`POST /api/session`) for an `HttpOnly; SameSite=Strict` cookie and removes it from the address bar with `history.replaceState`.
  - Every request must carry a `Host` of `127.0.0.1:<port>` or `localhost:<port>`, and writes must carry a matching `Origin`. This blocks DNS-rebinding attacks and other local web pages.
- "Open in editor" runs `$WASMS_EDITOR` or `$EDITOR` with the file path, or returns a `vscode://file/<path>` link.

**F5. A reference index in `@wasms/core`.** `Graph.references()` returns every typed edge `{from, to, field, path}`, found the way `WASMS-L002` finds references, plus derived edges (Control → Interaction from `activeControls`, Interface → State from `applicableStates`, AuthScheme → Interaction from `sessionCheck`). `Graph.edgesOf(id)` gives incoming and outgoing edges. The sidebar, table, graph, inspector Relations tab, delete warnings and the future MCP server all use it.

**F6. Tests.** Move the Playwright smoke test into `apps/explorer/e2e/` and run it in CI. Component tests (Vitest with Testing Library) for editors and panes.

**F7. Scale fixture from the start.** A generated model of 1,000 Interactions and about 5,000 documents, checked into `apps/explorer/fixtures/` or generated in CI. Every view is tested against it in the phase that builds it, not at the end. Targets:

- Load and validate in under 2 seconds.
- 60 frames per second when panning the graph with up to 500 nodes on screen.
- Surface Table scrolls smoothly through all 1,000 Interactions (virtualised rows).
- An edit shows field errors within 50 ms and full validation within 1 second.

**F8. Sync with recent work on `main`** (`3298798`, `4e9a319`). The explorer shows and uses:

- the `unauthenticated` disposition, separately from `denied`, everywhere dispositions appear;
- `AuthScheme.sessionCheck`, `unauthenticatedSignature`, session-identifier `rotation` and `companionTokens`;
- `detection` on Observations and Findings (scan write-back);
- `Exchange.wireRef` and `Exchange.batch` in the evidence viewer;
- lint rules `WASMS-L018`, `L019` and `L208`;
- `@wasms/materialize` for every protocol it supports (REST, document, GraphQL, SOAP).

## 4. The workbench shell

### 4.1 Three panes, customisable

Every view uses the same shell, so switching views keeps the selection and context:

```text
┌ top bar (40px): app selector ▾ · Apps · Surface Graph Matrix Composer Validator Glossary · ⌘K search · save state ┐
├ Model Explorer ─┬ active view ─────────────────────────────┬ Inspector ─────────────┤
│ tree / types /  │ Surface Table, Graph, Matrix, Composer,  │ Summary Relations      │
│ groups / review │ Validator or Glossary                    │ Validation Evidence    │
│ queue           │                                          │ JSON                   │
├─────────────────┴──────────────────────────────────────────┴────────────────────────┤
└ status bar (24px): backend and path · counts · errors · warnings · analysis · unsaved ┘
```

Ryan asked for the panes to be customisable. Each side pane (Model Explorer and Inspector) can be:

- **resized** by dragging its edge, with a minimum and maximum width;
- **collapsed** to a narrow icon rail and restored by clicking the rail or with a shortcut (`[` and `]`);
- **hidden** entirely, for a full-width view;
- **docked on either side,** or docked at the bottom (useful for the Inspector under a wide table or graph);
- **detached** into a second browser window (the Inspector follows the selection in the main window), for people with two screens.

The active view can also split horizontally, for example Graph above and Surface Table below, with the selection shared.

Layout choices are saved per user and per view (browser storage; `.wasms/ui.json` with the server backend), and a "Reset layout" command restores the default. Three presets ship: **Triage** (table, inspector open), **Explore** (graph wide, inspector collapsed) and **Review** (validator, inspector docked at the bottom).

### 4.2 Model Explorer (left pane)

Switchable groupings:

- **Site map:** Target Scope → Interface → `group` → path segments.
- **By type:** Actors (Principals, Roles, States, Auth Schemes, Contexts), Workflows, Data (Shapes, Entities), Controls, Findings.
- **Review queue:** objects by `reviewStatus`, unverified provenance, and open validation results.

A filter box at the top, counts per branch, and the same context menu as everywhere else (Section 5.4).

### 4.3 Surface Table

A virtualised table of Interactions (and, by switching, of any object type):

- Columns: method or operation, path or name, Interface, group, safety, review status, one dot per State coloured by disposition, untested count, Findings, validation results, provenance. Columns can be shown, hidden, reordered and resized.
- Sort by any column; filter by any column; a free-text filter; saved filters.
- **Multi-select bulk actions:** set `reviewStatus`, `group`, `tags`, `safety`, `doNotFuzz`; mark provenance verified; delete (with reference warnings).
- **Inline editing** of simple cells (group, safety, review status, description).
- Row actions match the graph's context menu.

### 4.4 Inspector (right pane) and two-speed editing

Tabs:

- **Summary:** curated, type-specific fields. Small, frequent edits happen here, inline: description, safety, `doNotFuzz`, review status, group, provenance verification, Finding status. Drawers add an Observation, a parameter or a Finding without leaving the view.
- **Relations:** incoming and outgoing references from F5, grouped by field.
- **Validation:** this object's lint and analysis results, with quick fixes where mechanical.
- **Evidence:** linked exchanges in a request and response viewer, loaded on demand, including wire records and batch timing.
- **JSON:** the raw document.

The **expanded editor** (the "⤢" button, or `#/app/<slug>/object/<id>`) handles deep structural edits: nested Shapes, Workflow steps, Criteria, and the full JSON. It opens as a split pane over the active view by default, or as a full page.

## 5. Graph

### 5.1 Rendering

React Flow for drawing and interaction, ELK for layout in a Web Worker (D3). At these model sizes the cost is the number of drawn elements and the layout calculation, not JavaScript speed. A custom renderer would have to rebuild text layout, hit-testing, accessibility, selection, drag, edge routing and zoom.

| Option | Drawing | Strengths | Limits for WASMS |
| --- | --- | --- | --- |
| **React Flow** (MIT) | DOM and SVG | Nodes are React components; built-in pan, zoom, minimap, drag, multi-select, keyboard support; skips off-screen nodes (`onlyRenderVisibleElements`). | DOM cost above a few thousand drawn nodes, which the collapse-and-focus design avoids. No layout of its own. |
| **ELK** (`elkjs`, EPL-2.0) | Layout only | Layered layout, nested containers, edge routing; runs in a worker. | About 1.4 MB, loaded lazily in the worker. |
| Cytoscape.js (MIT) | Canvas | About 10,000 elements; many layouts. | Nodes are styled shapes, so rich cards and inline controls take more work. |
| Sigma.js (MIT) | WebGL | 100,000+ nodes. | Built for network overviews, not detailed cards. |
| Custom WebAssembly renderer | Any | Full control. | Months of work, no gain at these sizes. |

If ELK proves too slow, try Graphviz compiled to WebAssembly (`@hpcc-js/wasm`, Apache-2.0) for layout behind the same worker interface. If a view ever needs more than about 5,000 detailed nodes at once, add a Sigma.js overview mode. No renderer spec is written until a measurement shows the need.

The graph's jobs, now that the Surface Table handles triage of long lists: **architecture overview**, **neighbourhood focus**, **data flow**, **Workflow sequences** and **authorization and auth-chain lenses**.

### 5.2 Node design: five families

| Family | Types | Form |
| --- | --- | --- |
| Zone frame | Target Scope, Interface | Hairline container with a compact monospace header (`REST · api.acme-store.test · 7`). Holds its children when expanded. |
| Operation bar | Interaction | Compact row: method or operation badge, path or operation name, a strip of State dots coloured by disposition, a glyph for destructive or external `safety`. |
| Actor rail | State, Principal, Role, Auth Scheme, Context | Left accent bar, type icon, name, one secondary line (Principal and roles, or scheme type). |
| Data block | Shape, Entity, Workflow | Monospace header with type (`Shape · uuid`, `Entity · Order`, `Workflow · 4 steps`). |
| Callout tag | Control, Finding | Small bordered block: shield for Controls, severity stripe for Findings. Shown or hidden from the lens bar. |

Within a family the icon and type label tell types apart. At rest a node shows at most three signals: type or method, name, and one status cue. A dashed outline means unverified provenance. Further badges (validation counts, Findings, untested cells) and edge labels appear on hover, on selection, or when a lens asks for them. Hovering or selecting an object highlights its edges and fades unrelated nodes.

Edges: containment (solid, neutral), reference (thin; field name on hover), authorization (Interaction → State, coloured by disposition), data flow (dashed), Control coverage.

### 5.3 Navigating

- **Overview** (default): Application, Target Scopes and Interfaces as collapsed frames with counts.
- **Focus:** an object and everything within N hops (1 to 3), incoming and outgoing, over every edge type from F5.
- **Lens bar:** Default, Authorization (choose a State; colour Interactions by its disposition, including untested), Auth chain, Data flow (choose a Shape), Validation, Provenance, Review status. Controls and Findings toggle here.
- Filters shared with the Surface Table; minimap; fit and zoom to selection; keyboard movement between neighbours; saved views (D8); export as SVG or PNG.

### 5.4 Actions

One action list, shown in the right-click menu, the hover toolbar (three most common actions per type), the command palette, the Surface Table row menu and the Model Explorer. Actions that write are hidden when the backend is read-only.

| Applies to | Actions |
| --- | --- |
| Any object | Inspect · Edit (expanded) · Focus here · Copy id · Copy JSON · Open file in editor (server) · Show in validator · Delete (lists objects that refer to it) |
| Interaction | Compose request · Copy as cURL · Build request template (`@wasms/materialize`) · Show in matrix · Add Observation for State… · Add parameter · Mark reviewed · Raise Finding |
| Observation | Test signature against evidence · Compare evidence with… · Raise Finding |
| Interface | Add Interaction · Expand or collapse · Set default signatures |
| State | Show authorization lens · Trace auth chain · Open establishing Workflow |
| Principal | Create State for this Principal |
| Workflow | Show as sequence · Add step |
| Shape | Show data flow · Promote inline Shape to standalone · Link to existing Shape |
| Finding | Show targets · Change status |
| Target Scope | Add Interface |

### 5.5 Workflow views

- **Workflow sequence:** steps in order with bindings drawn between them; the Interactions used are highlighted on the main graph.
- **Auth chain** for a State or Auth Scheme: `Principal (secret handle)` → `login Workflow` → `$session` outputs → `State request inputs` → `sessionCheck` / refresh Workflow → companion tokens. Broken or missing links are marked, so a tester can see whether automated replay will keep a session alive.

## 6. Authoring features for live testing

These target the loop of a live engagement: capture a request, attach it to the model, test its signature, check the matrix, raise a Finding.

1. **Quick capture** (`⌘⇧N`, or "Capture HTTP" in the toolbar): paste a raw HTTP request or a cURL command, and optionally the raw response, from Burp, Caido or the browser's developer tools.
   - The path is matched with `inferPathTemplate()` and `interactionSignature()`. If an Interaction matches, the capture becomes an Observation on it (pick the State and disposition). Otherwise a new Interaction is scaffolded with its parameters and inline Shapes.
   - A pasted response becomes an evidence exchange (`toExchange`), fills `response.status`, and proposes a response signature.
   - M5's HAR and Burp importers will reuse the same matching code.
2. **Criterion tester:** inside every Criterion editor (Observation signatures, Interface `defaultSignatures`, Control `blockSignature`, `AuthScheme.unauthenticatedSignature`, `sessionCheck`), pick a linked exchange or paste a response and see pass or fail per Criterion with the evaluated values, using `evaluateCriterion`.
3. **Evidence diff:** compare the exchanges of two Observations on the same Interaction (for example, own order versus another customer's order) by status, headers and JSON fields. Clicking a differing field records it in `fieldAccess`.
4. **Shortcuts that save boilerplate:** promote an inline Shape to a standalone Shape (or link an existing one); create a Principal and its State in one step (wiring `roleRefs`, `principalRef`, `authSchemeRef`, `establishedBy`); raise a Finding from an Observation or a validation result with `targetRefs`, `evidence`, `code` and `kind` prefilled.
5. **Keyboard-first use:** `⌘K` or `Ctrl+K` for the command palette and object search (path, method, operation, parameter, Shape, id, action); `g s`, `g g`, `g m`, `g c`, `g v`, `g l`, `g a` to switch views; `j` and `k` to move through lists; `e` to edit; `f` to focus in the graph; `[` and `]` for the side panes; `Esc` to clear.

### 6.1 Editors

Forms are **purpose-built per object type**, not generated from the schemas: the schemas' `allOf`, `if`/`then`, eight-way `oneOf` and recursive inline Shapes make generic schema forms clumsy. Each editor is assembled from shared field components:

- `RefPicker`: searches existing objects of the right type by name, path or id; nobody types a ULID.
- `ValueSourceEditor`: a segmented switch between `literal`, `expression`, `computed`, `roleRelative`, `generated`, `fuzz`, `external` and `variable`, with expression completion.
- `ShapeEditor`: inline or reference, kind picker, nested properties, "Promote to standalone".
- `CriterionEditor`: type, context and condition with completion, and the live tester.
- `VocabCombobox`: registry terms with aliases and `x-` support.
- `ProvenanceEditor`: origin, verified, confidence, evidence picker on one line.

CodeMirror 6 JSON mode is the fallback for anything else, including `x-` extensions. Schema validation runs on every change in both modes.

## 7. Validator (renamed from Lint)

The view and its label become **Validator**; CLI commands and rule ids are unchanged. Three groups:

1. **Structure** (`WASMS-L0nn`).
2. **Completeness and scan readiness** (`WASMS-L1nn`, `WASMS-L2nn`).
3. **Analysis** (`WASMS-A0nn`, new): heuristic checks for likely problems in the model or in the target. Each result has a confidence and can be suppressed (D6) or resolved by an action.

Filters by group, level, rule and object; grouping by rule or object; quick fixes; "Focus in graph".

### 7.1 Analysis rules

| Id | Check | Notes |
| --- | --- | --- |
| A001 | **Signature against evidence:** evaluate each Observation's response signature (and its Interface's default signature for its disposition) against its linked evidence with `evaluateCriterion`. Report when the exchange contradicts the recorded disposition. | Deterministic. Loads evidence through the backend. |
| A002 | **Disposition conflict:** two Observations with the same Interaction, State, Contexts and equivalent inputs record different dispositions. | |
| A003 | **Privilege inversion:** a State whose Roles are a strict, *non-empty* subset of another State's Roles is allowed where the larger State is denied. | Requiring a non-empty subset keeps anonymous States out. Interactions used by Workflows with `standardFlow` `authentication`, `registration`, `password-reset`, `mfa-*` or `logout` are skipped. |
| A004 | **Unrecorded IDOR:** an `allowed` Observation with a `roleRelative: other` input and no Finding targeting it. | Medium confidence. Two actions resolve it: "Raise IDOR Finding" (`vulnerability`) or "Record expected access" (a `behavior` Finding). |
| A005 | **Privileged-looking endpoint open to low privilege:** path, name or group suggests administration (`/admin`, `/internal`, `manage`) and a State with no Roles or the lowest Role is allowed. | Low confidence. |
| A006 | **No negative test:** a state-changing Interaction has no `denied` or `unauthenticated` Observation. | |
| A007 | **Secret exposed in a response:** a response body Shape contains a `tracking: secret` Shape and is allowed for a low-privilege State. | |
| A008 | **Unused outputs and Variables.** | |
| A009 | **Unsafe fuzzing:** a `fuzz` Input on a `doNotFuzz` parameter, or fuzz Inputs on a state-changing Interaction whose Workflows have no `teardown`. | |
| A010 | **Out of scope:** an Interaction's URL matches its Target Scope's `excludes`. | |
| A011 | **Session gaps:** a State never sends its Auth Scheme's session identifiers or required companion tokens, or `expiresAfterSeconds` is set without a refresh Workflow. | Uses `companionTokens` and `rotation`. |
| A012 | **Overlapping paths and duplicate Shapes:** a literal path that a parameterised path also matches (`/users/42` beside `/users/{userId}`), and standalone Shapes with identical structure. | Interactions that differ only in parameter names are already `WASMS-L005`. |
| A013 | **Stale facts:** linked evidence older than a configurable age (default 90 days), by `entry.startedDateTime`, falling back to the document id's creation time (`idTime`). | The provenance schema has no time field. |
| A014 | **Orphan data flow:** a standalone Shape used only as an Input and never produced by an Output, or an Entity that Principals own but no Interaction uses. | Points at missing endpoints or links. |
| A015 | **Dead Controls and Auth Schemes:** a Control whose `appliesTo` matches no Interaction (often a broken `pathPattern`), or an Auth Scheme no State uses. | |
| A016 | **Possible CSRF gap:** a state-changing Interaction on a `session-cookie` scheme with no `companionTokens` and no Finding about CSRF. | Low confidence. |

Each rule gets tests and a row in `docs/analysis-rules.md`.

## 8. Authorization matrix and request composer

Ryan will review these separately. This plan only:

- moves them into the shared shell (F1, Section 4);
- shows `unauthenticated` as its own disposition;
- makes an untested matrix cell offer "Add Observation", and adds matrix filters (Interface, group, review status, gaps only);
- lets the composer use `@wasms/materialize` for GraphQL and SOAP, and adds "Copy as cURL".

## 9. Glossary (replaces the tutorial)

A two-pane view: a searchable index on the left, the entry on the right. Four kinds of entry, built at runtime from the spec so they cannot drift:

- **Object types:** schema title and description, fields (name, type, description, required), and what the type references and is referenced by.
- **Vocabulary terms:** every registry entry with its description.
- **Rules:** every lint and analysis rule.
- **Concepts:** hand-written entries in `docs/glossary.json` for disposition, signature, provenance, State versus Context, value sources, expressions, readiness levels and similar (D7).

Each entry shows the loaded model's own instances ("This application has 4 States: …", linked), and links related terms. Field labels and badges across the app show the definition on hover and link to the entry.

## 10. Design system

`apps/explorer/DESIGN.md` is written first in E0 and every view follows it. It sets:

- **Themes:** neutral graphite dark by default (backgrounds around `#0D0F12` and `#13161B`, no blue or green tint), with a light theme (white and light grey, no warm or sage tint) one click away. Both defined as CSS custom properties.
- **Type:** IBM Plex Sans for the interface, JetBrains Mono for paths, ids, HTTP, code and numbers (`tabular-nums`). Both fonts are under the SIL Open Font License and are bundled, not loaded from a CDN.
- **Colour carries meaning only:** dispositions, methods and protocols, severity, validation level, and one selection accent. Everything else is neutral. Each meaning colour is checked for contrast in both themes and paired with a shape or text, so it does not rely on colour alone.
- **Density:** a 40 px top bar, a 24 px status bar, a 4/8/12 px spacing scale, 28 to 32 px table rows, panes separated by 1 px lines, 3 to 4 px corner radii, no drop shadows except on floating menus.
- **Not used:** Inter or Roboto; purple or indigo gradients; glass and blur effects; uppercase small "eyebrow" labels above headings; fully rounded pill badges; nested padded cards; decorative illustrations; card grids for content.

## 11. Gemini's review: what was adopted

Adopted: the Surface Table and persistent sidebar (D9); two-speed editing (4.4); purpose-built editors instead of generated schema forms (6.1); the fragment token, cookie exchange and Host and Origin checks for `wasms serve` (F4); incremental worker deltas and lazy evidence methods (F2, F3); syncing with `main` (F8); corrections to A003, A004, A012 and A013, and new rules A014 to A016 (7.1); quick capture, the Criterion tester, evidence diff, auth chain, accelerators and keyboard shortcuts (Sections 5.5 and 6); the design system (Section 10); five node families (5.2); testing at scale from the start (F7); the phase order (Section 12).

Changed: A003 skips authentication flows through the Workflows that use an Interaction, because `standardFlow` is a Workflow property, not an Interaction property. The design system adds a contrast check and a "colour is never the only signal" rule. Panes gain docking, detaching and presets, at Ryan's request.

Not taken as fixed: the specific hex values in the review are a starting point for `DESIGN.md`.

## 12. Phases

Each phase ends with passing CI, Playwright coverage of what it added, a run against the scale fixture, and a short demo for review.

| Phase | Content | Depends on |
| --- | --- | --- |
| **E0 Foundations and design** | `DESIGN.md` and theme tokens; F1 module split and routing; F2 store and validation worker; F3 backends (bundled and browser) with lazy evidence; F5 reference index in core; F6 tests; F7 scale fixture; the three-pane shell with customisable panes (4.1) and status bar. | none |
| **E1 Core workbench** | Model Explorer (4.2), Surface Table read-only with sorting, filters and selection (4.3), Inspector tabs read-only (4.4), graph with overview, focus, five node families and the default lens (5.1–5.3), command palette, read-only actions (5.4). | E0 |
| **E2 Authoring** | Inline quick edits, bulk actions, drawers; purpose-built editors and CodeMirror (6.1); expanded editor; create and delete with reference warnings; quick capture; Criterion tester; evidence diff; Shape promotion; Principal and State creation; Finding creation; browser-backend saving and zip export; send unsaved edits to detached pane windows (they load their own copy from storage, so today they show saved state only). | E1 |
| **E3 Local server and app management** | `wasms serve` (F4), server backend, application management page, open in editor, change reloading, saved layouts and pane settings on disk. | E2 |
| **E4 Validator, matrix and composer** | `analyzeGraph` with A001–A016, `wasms analyze`, `docs/analysis-rules.md`, suppressions, the Validator view; matrix and composer additions (Section 8). | E0 (core rules can start at once) |
| **E5 Glossary and lenses** | Glossary (Section 9) with hover definitions; authorization, auth-chain and data-flow lenses; Workflow sequence view; SVG and PNG export. | E1 |

The core work in E4 (analysis rules) and the glossary content in E5 do not depend on E1 to E3, so they can run in parallel sessions once E0 lands.

## 13. Out of scope

- The SQLite store, importers and automatic verification (M5); the server backend is built so M5 can replace the folder storage behind it.
- The MCP server (M6) and the Burp extension (M8).
- Multi-user editing; the decision of 2026-12-14 was to take turns.
