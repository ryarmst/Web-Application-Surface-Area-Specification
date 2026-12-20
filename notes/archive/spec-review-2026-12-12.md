# WASMS 0.5.0 — critical review

Reviewer: Claude (Opus 5.5), 2026-12-12. Written as a devil's advocate: the aim is to find what will break when WASMS meets real engagements, not to restate what works. A second model will review independently; findings are numbered so the two reviews can be compared.

## Target end state used for this review

1. Model web applications and APIs: REST first, but also GraphQL, RPC-style (Salesforce Aura, JSON-RPC), WebSocket and browser-driven surfaces.
2. Drive a **deterministic scanning engine** from the model.
3. Let **language models** read, query and extend the model.
4. **Ingest from Burp** to build the model.
5. A **standalone web application** for humans to explore and edit the model.

Each finding is tagged with the goals it blocks: `[model]`, `[scan]`, `[llm]`, `[burp]`, `[ui]`.

## State of the repo at review time

- Schema set 0.5.0: 16 core objects, 5 workflow schemas, 16 Shape Kinds, 3 representation schemas (REST complete; GraphQL and WebSocket are stubs).
- One example (`examples/simple-spa`). It validates cleanly: 38 documents against the schemas, Shapes against their Kinds, refs and `uri`s resolve, REST path tokens match parameters, `${vars}` are declared. (Checked with a throwaway Python `jsonschema` script, not with repo tooling, because the repo has none.)
- `packages/rest-transformer`: 5/5 tests pass. `apps/explorer` builds (Vite, 232 kB JS).
- Nothing validates the schemas or examples automatically. CI only deploys the explorer.

## Verdict

The core ideas are sound and worth keeping: observational rather than prescriptive, Observations as State × Inputs → disposition, Shapes as the join key for data flow, Principals with `owns` for IDOR, Arazzo-style Workflows. The schemas are clean and well documented.

The spec is weakest exactly where the end-state goals put pressure on it:

- It has **no evidence layer** and **no model of the response**, so neither a scanner nor an LLM can tell "allowed" from "denied" without a human (findings 1, 2).
- **How a State gets its session is undefined**, and the example papers over it (finding 3).
- There is **no rule for what makes two requests the same Interaction**, so Burp import and merging are undefined (finding 4).
- The file layout, **redundant bidirectional refs**, and **hierarchical ids** will fight an editor UI and automated import (findings 6, 7, 8).

Several capabilities from the early `aasm 0.1` prototype in `Resources/Notes` were lost during refinement and should come back: response baselines, `auth_coverage`, per-assertion `confidence`/`verified`, and explicit produces→consumes edges.

Recommendation: do one more spec revision (0.6) focused on findings 1–8 **before** building Burp import or the editor, because both are built on exactly those decisions.

---

## A. Structural problems (fix before building tooling)

### 1. No evidence layer `[burp] [scan] [llm]`

`Observation.examples[].ref` points at an "evidence store built later". For a spec whose whole claim is *evidence-backed description*, the evidence is the foundation, not an add-on:

- Burp import produces raw exchanges first and model objects second. Without an Exchange object there is nowhere to put the import.
- A scanner needs baseline exchanges to diff against (status, length, body hash, timing). The `aasm` prototype had `baseline: { length, latency_ms }`; 0.5.0 dropped it.
- An LLM asked "why do we believe this endpoint is denied for customers?" needs the request and response.

**Proposal:** add an `Exchange` object (or adopt HAR 1.2 entries as the payload) with a content-addressed id (`sha256` of the normalized raw request/response), stored outside the JSON graph (e.g. `evidence/` or a database). Observation references exchanges. Redaction of `tracking: "secret"` values happens **at ingestion**, before storage.

### 2. Responses are barely modeled; `disposition` is unverifiable `[scan] [llm]`

An Observation records `disposition: "denied"` but nothing says *what denial looks like* for this application: 403, 401, 200 with `{"error":...}`, 302 to `/login`, or an empty list. Outputs are a flat list of values with a free-string `location`. There is no status code, no response headers, and no response body Shape.

This is the single biggest gap for automated authorization testing. A scanner re-running `list-users` as `customer-a` cannot decide pass or fail.

**Proposal:** give each Observation an optional `response` block:

```json
"response": {
  "status": 403,
  "headers": [{ "name": "Content-Type", "shapeRef": "..." }],
  "bodyShapeRef": "acme:store:shape:error",
  "signature": [ { "type": "jsonpath", "context": "$response.body", "condition": "$.code == 'FORBIDDEN'" } ]
}
```

`signature` reuses the existing Workflow `Criterion` object, so "how do I recognise this disposition" and "did this workflow step succeed" become the same machinery. Also consider an Interface-level default "denied signature" so it isn't repeated everywhere.

### 3. How a State gets its session is undefined, and the example hides it `[scan] [model]`

In the example:

- State `customer-a` sends `Authorization` from `$principal.credential.secretRef`. That expression yields the **secret handle** (`secret:acme-store/customer-a`), not the secret. The Authorization Shape requires `^Bearer .+$`, which the resolved value would not match either.
- The `login` Interaction says it `producesState: customer-a` and returns a `token` Output, but nothing connects that token to the State's Authorization header. The two halves of the authentication story don't touch.
- The example has no Workflow at all, though Workflows are a headline 0.3 feature.

Real scanners fail most often here: tokens expire, CSRF tokens rotate per request, cookies are set by the server, refresh flows exist, MFA blocks automation.

**Proposal:**
- `State.establishedBy`: a `workflowRef` whose outputs feed the State's Inputs (`from: "$workflows.login.outputs.token"`). The pre-provisioned token case becomes a trivial one-step Workflow, or a `secret()` expression.
- A distinct expression for secret resolution (`$secrets.<handle>` or `$principal.credential.value`), separate from reading the handle.
- `State.session`: validity hints (expiry, refresh workflow, "re-establish on 401", detection of logout responses).
- A `computed` value source for per-request values: CSRF token extracted from the previous response, HMAC of the body, timestamps, nonces. The early notes already asked for "hashof(HTTP body)". Variable providers today are `fuzz | workflow | role-relative | generated | external`; none of them covers this.
- Add a login Workflow to the example and make the authenticated States use it.

### 4. No identity rule for Interactions (what makes two requests "the same") `[burp] [model]`

Nothing defines when two observed requests are the same Interaction:

- `/users/123` and `/users/456`?
- The same path with different query-parameter sets?
- The same URL carrying different GraphQL `operationName`s, or Aura action descriptors?

Linter rule 6 touches this for REST content types only. Without a rule, re-importing Burp history duplicates everything, two testers produce conflicting graphs, and coverage can't be computed.

**Proposal:** define an **Interaction signature** per `formType`, a canonical key computed from the representation:

| formType | signature |
| --- | --- |
| REST | method + normalized path template + request content type |
| GraphQL | operation type + operation name (or a hash of the normalized document) |
| Aura | action descriptor |
| JSON-RPC | method |

Specify how path templates are inferred (numeric, UUID and high-entropy segments become params). This is both an importer rule and a lint rule: two Interactions with the same signature on one Interface is an error.

### 5. Documents carry no spec version `[model] [ui]`

`wasms.json` declares `"const": "0.5.0"`, but no graph document says which version it was written against. The spec has had breaking changes almost every release (0.3 roles and workflows, 0.4 representations, 0.5 Shapes), so this blocks safe migration and mixed-version loading.

**Proposal:** a required `wasmsVersion` on Application (and optionally on every document), plus a migration-tool policy. Also add a `CHANGELOG.md`; the docs reference 0.2–0.5 changes that are recorded nowhere else.

### 6. Redundant bidirectional references will drift `[ui] [burp]`

The same fact is stored in two or three places:

- Application `interfaceRefs` → Interface `interactionRefs` → Interaction `interfaceRef` (both directions).
- Application `stateRefs` **and** Interface `stateRefs`.
- Application `shapeRefs` lists every Shape, though Shapes are already found by id.
- States are attached in three ways: Interface `stateRefs`, Interaction `preconditions.statesAnyOf`, Observation `stateRef`.

Every editor operation (add an Interaction, move it, delete a State) must update several files consistently. Linter rule 2 exists only to police this redundancy.

**Proposal:** store containment in **one direction only** (child → parent: `interfaceRef`, `applicationRef`) and derive collections by indexing. Keep the Application as a manifest only if a file-based distribution needs one, and make it generated.

### 7. Hierarchical, human-chosen ids are brittle `[ui] [burp]`

`acme:store:iface:rest-api:get-profile:obs:self` encodes its containment path. Renaming the Interface or moving the Interaction changes every id and breaks every ref. Automated import must also invent unique human slugs, and two importers will collide.

**Proposal (pick one):**
- (a) Opaque stable ids (ULID) plus `name`/`slug` for display. The hierarchy lives in refs, not ids. Recommended once an editor exists.
- (b) Keep hierarchical ids but declare them immutable after creation (a rename changes only `name`), and specify an import slug algorithm with collision handling.

### 8. Files as canonical storage vs. the editor and importer `[ui] [burp] [scan]`

Multi-file JSON is good for review and git diffs. It is poor for:

- concurrent editing from a web UI
- incremental Burp imports (thousands of objects)
- queries such as "every Observation where State X was denied"
- the observed-value store that `tracking: "essential"` presupposes, which doesn't exist (linter rule 11 references it)

Relative `uri`s already differ between files (`states/x.json` from the Application, `../states/x.json` from the Interface).

**Proposal:** treat the JSON documents as the **interchange format** and back the tooling with a store (SQLite is enough to start) that also holds evidence and observed values. Import and export are lossless. Decide this before writing the editor backend.

---

## B. Specification gaps

### 9. Schema enforcement leaks `[model] [ui]`

- **Inline Shapes are not validated by their Kind.** `rest-parameter.shape` and container children reference `shape-base.json`, which has no `additionalProperties: false`, so any typo passes.
- **Standard tooling can't validate Shapes.** "No central Kind dispatcher" means an ordinary validator (ajv, VS Code autocomplete) cannot validate a Shape at all; every consumer needs custom code. **Proposal:** *generate* a `shape.json` dispatcher (`if kind == X then $ref kinds/X.json`) from `schemas/kinds/`. Extensibility stays, standard tooling works.
- **An unknown `formType` validates anything.** `Interaction.representation` is `additionalProperties: true`. Either require a known `formType` or explicitly mark unknown ones as `x-` extensions.
- **Kind URLs don't resolve.** Shapes name Kinds by full URL (`https://wasms.dev/schemas/kinds/uuid.json`), which is verbose and not currently resolvable. Short names (`"kind": "uuid"`) mapped through the catalog are friendlier for humans and LLMs.
- **Library objects are referenced three different ways:** Kinds by URL, Encodings by `wasms:encoding:*` id, Technologies by `library:technology:*` id. Pick one.
- **`Observation.when` is free-form**, so tools can't use it. It also duplicates `Variable.ownership` in the example (`when.ownership: "other"` and `ownership: "other"`).

### 10. `disposition` is too coarse, and authorization is often per-field `[scan]`

- **Missing values:** `rate-limited`, `redirect` (e.g. to login), `partial`. An "error" disposition doesn't distinguish an application error from a WAF block.
- **Field-level authorization is invisible.** Broken object-property-level authorization (an admin sees `email`, a customer doesn't, or a customer can *write* `role`) is per field, not per request. Outputs need a way to say "this property was present or absent under this State", and request bodies need "this property was accepted or ignored" (mass assignment).

### 11. The core is still shaped by REST `[model]`

- `Input.location` is the REST enum `path | query | header | cookie | body`.
- An "Interaction = one capability" equals an endpoint only for REST. Your own notes flag "single endpoint, multiple operations" for Aura and GraphQL.
- The GraphQL and WebSocket stubs are too thin to show whether Shapes, Inputs and Observations generalise.

**Proposal:** before 0.6 is frozen, model one non-REST protocol end to end in an example (GraphQL or Aura, whichever you test most). Fix whatever in the core it breaks. Make `location` formType-specific: GraphQL `variables/#/x`, Aura `message/actions/0/params/x`.

### 12. There is no browser or client-side surface `[model]`

The spec is called *Web Application* Surface Mapping, but nothing models:

- pages and SPA routes, or HTML form posts
- client-side storage (localStorage tokens)
- postMessage handlers, DOM sinks, or which JS bundle calls which API

The TODO lists "browser/document representation". This matters for DOM XSS, CSRF and open-redirect testing, and for LLM agents that drive a browser rather than raw HTTP.

### 13. No test-case, coverage or test-result objects `[scan] [llm]`

The founding notes make **coverage** and **reusing knowledge across engagements** the core value. The model has Findings (behavioural facts) but nothing for:

- a **TestCase**: a check applied to Interaction X as State Y with payload set Z
- a **TestRun / Result**: when it ran, which engine, pass/fail, evidence
- **coverage**: which States were *not* tried; the prototype's `auth_coverage.not_tested_as`

Without these the scanner has nowhere to write results, and "what did we test last year" is still unanswerable.

### 14. Findings are deliberately not vulnerabilities, but vulnerabilities have no home `[model]`

The deliberate split is fine. The spec should still either define a Vulnerability/Issue object (with CWE and a link to Observations and evidence) or state that issues live in an external system, keyed by WASMS ids. Also:

- Findings carry no target ref. They are only reachable from a parent's `findingRefs`, so the link is one-way.
- Findings carry no evidence.

### 15. Scanner safety and scope controls are missing `[scan]`

- Target Scope has an include `urlRegex` but no **excludes** (logout, delete-account, payment, `/admin/danger`).
- Nothing marks an Interaction as **destructive or unsafe to fuzz**: sends email, charges money, deletes data, is rate-limited, is irreversible. Outcome `effect: delete` hints at it, but a scanner policy needs an explicit `safety`/`risk` hint and a per-Interaction rate limit.
- Workflows have no **teardown** (delete what the test created). Fixture setup and cleanup are needed for repeatable and continuous testing.
- There are no **insertion-point hints**. Which parameters are reflected, which reach which sink? The prototype had `sinks: [{kind: reflection, context: json_body}]`.

### 16. Provenance and confidence are optional and too thin for mixed human/tool/LLM authorship `[llm] [burp]`

Provenance exists only on Observation (optional) and Finding. It has `source` and `observer` but no `confidence`, no `verified`, and no "last confirmed" date. Once LLMs and importers write to the graph, every assertion-bearing object needs to say who asserted it and how sure they are. A Shape's inferred `kind`, a `semantic` label, and a `disposition` can each be a guess. The prototype had `confidence` and `verified`; bring them back and put them on more objects, or attach them per property.

### 17. Three expression syntaxes, and no escaping `[scan] [llm]`

The spec uses:

- `${name}` for Observation Variables
- `{name}` for REST path tokens
- `$expr` and `{$expr}` for runtime expressions

`derived-requests.http` already shows a hybrid, `${$principal.credential.secretRef}`.

More seriously, there is **no escaping rule**. Captured security traffic routinely contains literal `${...}` (template-injection payloads, JS template strings). A Burp import storing `"value": "${7*7}"` would be parsed as an undeclared variable.

**Proposal:** a single expression syntax (e.g. `{$vars.name}` alongside `{$steps...}`), a formal grammar, and an escape (`$${`). Literal observed values go in a field that is never interpolated, e.g. `literal`.

### 18. States multiply combinatorially `[model] [ui]`

A State binds one Principal plus every ambient condition, and States are never merged. N principals × tenant × MFA-on/off × feature flag × device means one State per combination. The example already shows the cost: `get-profile` preconditions list the specific principal States (`customer-a`, `customer-b`) instead of saying "any customer".

**Proposal:**
- Allow preconditions to require **Roles** (`rolesAnyOf`), not only States.
- Consider splitting State into **actor** (Principal plus session) and **context** (orthogonal conditions), resolved together at run time while each stays complete on its own.

### 19. Required `description` everywhere taxes automation `[burp] [llm]`

Inputs, Outputs and Outcomes (often near-duplicates of their parameter) each require a non-empty `description`. An importer must invent filler ("The userId input"), which is noise for humans and wasted tokens for LLMs. Make `description` optional below the document level and require provenance instead.

### 20. Semantic vocabulary is open, and the registry it assumes doesn't exist `[llm] [scan]`

`semantic`, `standardFlow`, Finding `name`/`state`, and `credential.type` are all free strings. LLMs will invent synonyms (`identifier`, `id`, `object-id`), and scanner policies keyed on them will miss. Linter rule 15 warns about values "not in the semantic registry", but no registry exists. Seed small controlled vocabularies now (`registry/semantics.json` and similar) and lint against them.

---

## C. Tooling and integration notes for the end state

### 21. One shared core library; stop hand-copying types `[ui] [scan] [llm]`

`packages/rest-transformer/src/index.ts` and `apps/explorer/src/model.ts` each hand-declare TypeScript interfaces for WASMS objects, already partial and diverging from the schemas.

**Proposal:** a `@wasms/core` package that every consumer uses (CLI, explorer, importer, MCP server, scanner adapters):

- types generated from the JSON Schemas
- graph loader and resolver
- validator (including Kind dispatch)
- linter with stable rule ids, e.g. `WASMS-L005`, in place of `linter-rules.txt`
- Interaction-signature function (finding 4)

### 22. Burp integration path `[burp]`

1. **Offline first:** import a HAR or Burp XML export into Exchanges, cluster them into Interactions with the signature rules, infer Shapes from observed values, and assign Observations to States by session identifier (which header or cookie value maps to which Principal). This can be tested in CI without Burp.
2. **Then a Montoya extension:** "Send to WASMS" from the proxy history and Repeater context menus, live sync, and the reverse direction (open an Interaction or Observation in Repeater with its State applied). The repo's `.claude/settings.local.json` shows a `burpsuite` MCP server was available. That is a quick prototyping path, but not a substitute for a real extension.
3. The spec needs a way to declare **session identifiers** (which header or cookie identifies the actor) on the State or Interface, or the importer cannot attribute traffic.

### 23. LLM access through tools, not raw files `[llm]`

The graph is large and fragmented. Feeding files to a model wastes context and invites schema-invalid edits. Two things are needed:

- an **MCP server** over `@wasms/core` with query tools (`find_interactions`, `authz_matrix`, `get_shape`, `dataflow_for_shape`) and validated write tools (`add_observation`, which runs the linter before committing)
- a **compact projection** format: a token-efficient summary of an Interface or Workflow for prompting

### 24. Interoperability: export to OpenAPI early `[scan]`

Devil's-advocate question: why not OpenAPI with `x-` extensions, plus Arazzo and HAR? The answer is good: OpenAPI is prescriptive, single-protocol, and has no Observations, States or authorization matrix. But existing DAST tools (Burp, ZAP, Nuclei templates) already consume OpenAPI. A **one-way OpenAPI exporter** for REST Interfaces makes WASMS useful to existing scanners on day one, before your own engine exists. Reuse HAR as the evidence payload rather than inventing one.

### 25. The editor's key views `[ui]`

The current explorer is read-only, with a graph view and a request composer. The views that deliver the project's value proposition:

- **Authorization matrix**: State × Interaction → disposition, with untested cells highlighted
- **Coverage heat map**
- **Data-flow view**: follow a Shape from the Output that produces it to the Inputs that consume it (the prototype's `produces_consumes` edges)
- **Burp-like site-map tree**
- Inline lint diagnostics and a diff/merge view for imports

---

## D. Repo hygiene

Done in this pass:

- Removed the tracked `schemas.zip`, a byte-identical copy of `schemas/`.
- Deleted the `node_modules/`, `dist/` and `*.tsbuildinfo` that came in the zip. They were from another machine, already ignored, and regenerable.
- Removed the empty `examples/simple-spa/forms/` and `value-sets/` directories.
- Ignored `.claude/settings.local.json`.

Still open:

- **No git remote.** Pushing somewhere would give history a backup.
- **Uninformative commit messages** ("iteration", "updates"). The docs are the only record of decisions. Add `CHANGELOG.md` (finding 5).
- **No CI validation.** CI should validate the schemas themselves, the examples, and run the linter and tests. Today `pages.yml` only deploys the explorer.
- **`schemas/linter-rules.txt`** should become `docs/lint-rules.md` (normative, with rule ids). Rules 11 and 15 reference things that don't exist.
- **`docs/proposals/workflows-and-roles.md`** is accepted and implemented; move it to `docs/decisions/` (ADR style) so the proposals folder holds only open ones.
- **Terminology churn:** the folder is `forms/`, the docs page is "Representations", the field is `formType`. Choose `protocol` + `representation`, or keep `formType`, but use one name across directory, docs and fields.
- **Example gaps:** no Workflow and no Finding, though both are specified. `derived-requests.http` uses the hybrid `${$...}` syntax.

---

## E. Suggested order of work

1. **Decide the structural questions:** storage model (8), id strategy (7), one-direction refs (6), version field (5), expression syntax (17).
2. **Spec 0.6:** evidence/Exchange (1), response and disposition signatures (2), session establishment and computed values (3), Interaction signature (4), provenance and confidence (16), optional descriptions (19), scope excludes and safety hints (15).
3. **Fix the example:** a login Workflow, a Finding, a denied signature, a second protocol (11).
4. **`@wasms/core`:** generated types, loader, validator with Kind dispatch, linter, and a CLI `wasms validate`/`lint`. Add CI.
5. **HAR/Burp-XML importer** on top of core.
6. **TestCase, TestRun and coverage objects** (13). OpenAPI exporter (24).
7. **MCP server** for LLMs (23), then the **editor** web app (25). The editor could grow out of `apps/explorer`.
8. **Montoya extension** for live Burp integration (22).

## Open questions for Ryan

- Which non-REST protocol matters most in your engagements: GraphQL, Aura, SOAP or JSON-RPC? It should be the second protocol in the example.
- Will multiple testers edit one graph at the same time? That decides how urgent findings 7 and 8 are.
- Is git-diffable JSON a hard requirement (graphs stored per client engagement in a repo), or only an export format?
- Should vulnerabilities (pentest findings) live in WASMS or in your existing reporting system (finding 14)?
- What language should the scanning engine use? If it isn't TypeScript, `@wasms/core` should stay thin, with the JSON Schemas plus a lint-rule spec as the real contract.
