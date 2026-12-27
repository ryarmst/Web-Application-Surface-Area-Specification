# WASMS 0.6: decisions and plan

Status: **M0–M4 implemented on 2026-12-17. M7 implemented on 2026-12-20** as explorer phases E0–E5 ([archive/explorer-plan.md](archive/explorer-plan.md)); its changeset review queue came with M5. **M5 implemented on 2026-12-22** as phases S1 to S5 ([m5-plan.md](m5-plan.md)), with verification offline only (replay is left to the orchestrator). M6 and M8 are not started. Current state and who is working on what: [README.md](README.md). Deviation: TypeScript types are hand-written, not generated ([ADR 0020](../docs/decisions/0020-tooling.md)). Decisions were made by Ryan on 2026-12-14 to 2026-12-17 in response to [archive/spec-review-2026-12-12.md](archive/spec-review-2026-12-12.md); finding numbers (F1–F25) refer to that review. Revisions on 2026-12-17 fold in Gemini's review (`gemini/recommendations-for-0.6.md`, kept outside the repository, R1–R14); see [archive/gemini-reconciliation.md](archive/gemini-reconciliation.md).

Guiding rule (from the versioning decision): **break freely until first deployment, then avoid breaking changes.** 0.6 is therefore a deliberate clean break from 0.5; after the first real deployment, changes should be additive.

---

## 1. Decision log

### Storage, identity and structure

| # | Topic | Decision |
| --- | --- | --- |
| F8 | Source of truth | **Database is canonical; multi-file JSON is the interchange format.** SQLite first. Import and export are lossless **for the current state of the model**, so JSON stays diffable and reviewable in git. **Change history is never exported**: revisions and audit data stay in the database, and moving a model to another store loses them (decided 2026-12-17). Exported files go in **type folders named by id only** (`interactions/int_01J….json`), so renames never move files. A generated index (or the editor) maps ids to names for humans. |
| — | Collaboration | **Several testers, taking turns.** A shared store with per-object revision history and last-write-wins. No real-time conflict resolution yet. |
| F7 | Identifiers | **Type-prefixed ULID plus a human slug/name** (R6). Prefixes such as `app_`, `tgt_`, `ifc_`, `int_`, `obs_`, `shp_`, `ent_`, `st_`, `ctx_`, `rol_`, `prn_`, `auth_`, `wf_`, `ctl_`, `fnd_` are enforced by schema patterns, so a wrong-type reference fails validation. Ids never change; renames change only `name`/`slug`. Hierarchy lives in references, not ids. **The interchange format uses ULIDs only; slugs are never accepted as references.** Authoring must therefore be made accessible through tools (the editor, the Burp extension, CLI scaffolding, the MCP server) rather than through hand-written JSON. |
| F6 | References | **Child → parent only.** An Interaction has `interfaceRef`, an Interface has `applicationRef`, and so on. Collections are derived by indexing; any manifest is generated. One non-containment exception (R9): an Interface may list **`applicableStateRefs`**, the States expected as authz-matrix columns for it (default: all States of the Application), so an internal admin API and a public customer API don't produce false "untested" cells. |
| F5 | Versioning | **Every document is versioned against its schema** through a versioned `$schema` URL (`https://wasms.dev/schemas/0.6/core/interaction.json` or a short form). Add a CHANGELOG and a migration script for 0.5 → 0.6. **Compatibility:** stay 0.x and break freely until **1.0, which marks "deployed"**. From 1.0 on, semver applies: minor versions are additive only, and a removal needs a deprecation in one minor release plus a migration script in the next major. |
| — | Naming | **`protocol` + `representation`.** `formType` becomes `protocol`, and `schemas/forms/` becomes `schemas/protocols/`. |

### Evidence, responses and behaviour

| # | Topic | Decision |
| --- | --- | --- |
| F1 | Evidence | **HAR 1.2 entries, content-addressed** (sha256 of the normalised exchange). Metadata and parsed headers go in the DB; bodies are stored as **files on disk by hash** and exported to `evidence/`. `tracking: "secret"` values are redacted **at ingest**. Observations and Findings reference exchanges by hash. **WASMS does not keep all traffic.** Default retention: keep only **representative samples** per Observation (first, latest, and any that changed the disposition; duplicates by signature + response hash dropped); **cap body size** (e.g. 256 KB, keeping the full body's hash, length and content type); **skip bodies of static/binary content** (images, fonts, media, archives, static JS/CSS); and never purge or truncate exchanges that are **pinned** or linked to a Finding. |
| F2 | Responses | **A `response` block on each Observation:** `{status, headers, bodyShapeRef, signature[]}`. `signature` reuses the Workflow `Criterion` object. An Interface (or Control) may declare default allowed/denied signatures. **Outputs become optional named extracted values** (R10): each has a `from` (JSON Pointer, header or regex) and feeds Workflows and data flow. Whole response bodies are described only by `response`, never duplicated in `outputs`. |
| F10 | Disposition | **Extend the enum** with `rate-limited`, `redirected`, `blocked` and `partial`. Add **field-level authorization** as an Observation **`fieldAccess`** block (named after R10; replaces `propertyAccess`): `response[]` entries `{path, observed: present|absent}` and `request[]` entries `{path, observed: accepted|ignored|rejected}`, using JSON Pointers against the existing Shapes. Shapes are never forked per role, so `shapeRef` stays the data-flow join key (BOPLA, mass assignment). A `blocked` Observation names the `controlRef` responsible. |
| F4 | Interaction identity | **A signature per protocol**, i.e. a canonical key: REST = method + path template + request content type, **normalised** to lowercase `type/subtype` with parameters such as `charset` stripped, and **omitted for bodyless requests**, plus an optional **`discriminator`** (`{in: query|header|body, nameOrPath, value}`) for RPC-over-HTTP endpoints like `POST /api.php?action=deleteUser` or `X-Amz-Target` (R11); GraphQL = operation type + operation name (or a normalised document hash); SOAP = SOAPAction/operation + namespace; document = method + path + navigation kind. Duplicate signatures on one Interface are a lint error. Path-template inference rules are part of the spec. |

### Sessions, States and authentication

| # | Topic | Decision |
| --- | --- | --- |
| F3 | Sessions | **`State.establishedBy`** names a Workflow whose outputs feed the State's Inputs. **`State.session`** holds expiry, refresh Workflow, re-authenticate-on-signature (e.g. 401) and logout detection. A **`computed` value source** covers per-request values (CSRF token from the previous response, HMAC/hash of the body, timestamps, nonces). It calls a **small standard function set** (`extract`, `hmac`, `sha256`, `base64`, `now`, `uuid`, `random`) plus **named `x-` extension functions** that an engine declares. The linter warns on unknown functions. The function registry is designed to grow without breaking changes. Secret *values* get their own expression, distinct from secret *handles*. |
| F18 | State explosion | **Split actor and context.** State = actor (Principal + session); separate **Context** objects hold orthogonal conditions (tenant, MFA, feature flag, locale). An Observation keeps one `stateRef` plus optional **`contextRefs[]`**. **In 0.6 a Context is descriptive labels only and carries no request inputs** (revised after R2), so nothing is ever merged into a State; a condition that changes the request still needs its own State. Revisit after real engagements. Preconditions can require Roles (`rolesAnyOf`) and Contexts as well as States. Authz-matrix rows are the State × Context combinations actually observed. |
| — | OAuth | **An AuthScheme object plus a Workflow.** AuthScheme covers issuer, endpoints, client, grant types, scopes and PKCE, and declares **`sessionIdentifiers`** (e.g. cookie `sid`, `Authorization: Bearer`) that the importer uses to attribute traffic to Principals. The store maps **hashed** observed session values to Principals; raw tokens are never written to graph JSON. A Workflow with `standardFlow: "oauth2-authorization-code"` runs over REST plus `document` navigations, and States reach it through `establishedBy`. |

### Expressions, metadata and vocabularies

| # | Topic | Decision |
| --- | --- | --- |
| F17 | Expressions | **One runtime-expression grammar** (`{$vars.x}`, `{$steps.…}`, `{$principal.…}`, `{$secrets.…}`) with a formal grammar and an escape. Observed values go in a **never-interpolated `literal` field**. `{name}` path tokens remain only inside REST `path`. |
| F19 | Descriptions | **Schemas check structure only; completeness is tiered lint** (revised with R7). A document needs only `id`, `$schema`, its parent ref, `name` and its discriminator (`protocol`, `kind`, `type`), so drafts and raw imports always save. `description` is optional everywhere, and an Interaction may have zero Observations. The linter reports readiness levels: **error** (broken refs, duplicate signatures, invalid Kind, path-token mismatch), **mapped** (missing descriptions, unverified inferred Shapes, unregistered vocabulary) and **scan-ready** (no Observations, no denied signature, State without `establishedBy`). |
| F16 | Provenance | **Compact epistemic provenance required; audit in the store** (revised with R5). Every top-level document requires `origin` (`observed`, `documented`, `inferred`, `manual`), `verified` and `confidence`, which is what automatic verification needs. Nested objects inherit these unless they override them. Who changed what and when (actor, timestamps, revisions) lives in the store and is exported only on request. |
| F20 | Vocabularies | **Registry plus lint warnings.** Seed `registry/*.json` for semantics, standardFlow, Finding names, credential types and Control types. Unknown values are allowed, but the linter warns and suggests the nearest term. Extensions use an `x-` prefix. |

### Values, Shapes and navigation (adopted from Gemini)

| # | Topic | Decision |
| --- | --- | --- |
| R1 | Input value sources | **An Input carries its value source directly**, as one of `literal` (never interpolated), `expression`, `computed`, `roleRelative` (`{ownership: self|other|any, entityRef?, shapeRef?}`), `generated`, `fuzz` or `external`. `Observation.variables` becomes optional and is used only when one dynamic value feeds two or more Inputs (e.g. `password` + `confirmPassword`). Observation `when` loses its job and is dropped or reduced. |
| R3 | Inline Shapes | **Inline by default, promote to shared.** One-off parameters (`page`, `limit`, `sort`), throwaway headers and single-use bodies stay inline. Standalone Shapes are for reusable domain types, cross-endpoint data-flow keys (`userId`, `sessionToken`), Entity fields and `tracking: essential | secret` values. The importer follows this convention, and the editor offers "promote to shared Shape" and "link existing Shape". |
| R8 | Navigation | Optional **`group`** (primary feature area, e.g. `checkout`) and **`tags`**, plus **`reviewStatus`** (`unreviewed`, `in-progress`, `reviewed`, `out-of-scope`) on Interactions, Workflows and Shapes. The editor can then slice by feature area and mapping progress, not only by URL tree (which fails for single-URL protocols like GraphQL and SOAP). |

### Schema mechanics

| # | Topic | Decision |
| --- | --- | --- |
| F9 | Shape validation | **A generated Kind dispatcher**: `schemas/shape.json`, generated from `kinds/`, so inline and standalone Shapes validate in any standard validator and editors get autocomplete. |
| F9 | Library naming | **Short names through the catalog**: `"kind": "uuid"`, `"encoding": "base64"`, technologies by short name. Extensions are namespaced or `x-`. |

### Protocols and surface

| # | Topic | Decision |
| --- | --- | --- |
| F11 | Protocols | Model **GraphQL, SOAP, and an OAuth flow** end to end in examples, alongside REST. The examples' job is to stress-test the core and fix whatever is still REST-shaped (e.g. `Input.location` becomes protocol-specific). |
| F12 | Browser | **A new `document` protocol** for HTML-serving Interfaces. Its Interactions are navigations, redirects and form posts. The Interface carries a **`client` block**: framework, CSP, SPA routes, storage keys, postMessage listeners, DOM sinks, JS bundles, and the API Interfaces those bundles call. A full client object model is deferred. |

### Controls (WAF and middleware)

From Ryan's follow-up to F10. **A `Control` object** with types such as `waf`, `rate-limiter`, `bot-detection`, `cdn`, `api-gateway` and `auth-proxy`:

- **Attachment by selector, with stacking** (revised with R4). A Control declares `appliesTo`: refs to Target Scopes, Interfaces or Interactions (a ref to a scope or Interface covers everything below it), plus optional `pathPattern` and `methods`, because real WAF and rate-limit rules follow path globs rather than the Interface tree. **Every matching Control applies (they stack)**; nothing silently overrides. An Interaction is taken out of a Control only by an explicit **exemption** (or a recorded **bypass**) naming that Control, with evidence. The editor resolves selectors minus exemptions into a flat "active Controls" list per Interaction.
- **Block signature:** Criteria that recognise this Control's responses, so `blocked` dispositions can be attributed to it.
- **Rate limits: observed only.** Each limit is recorded as measured, e.g. `{limit, window, key: ip|principal|session|parameter, enforcement signature, evidence}`. No expected or target values.
- **Bot defence:** 0.6 records observed `requiredClientTraits` descriptively (js-challenge, TLS/HTTP2 fingerprint, cookie, header order, captcha), each with its type and evidence. **How to satisfy a trait** (a Workflow, a browser engine, or manual) is deferred to the orchestrator design.
- **WAF rules:** known trigger classes and observed bypasses, with evidence.

### Scanner safety

| # | Topic | Decision |
| --- | --- | --- |
| F15 | Safety | Target Scope gets **exclude patterns**. Interactions get a **safety level** (`safe`, `state-changing`, `destructive`, `external-side-effect`) and **do-not-fuzz** flags. Workflows get a **teardown/finally** section. |

### Findings, testing and orchestration

| # | Topic | Decision |
| --- | --- | --- |
| F14 | Vulnerabilities | **Findings cover both behaviour and vulnerabilities.** A separate system reports them. A **required `kind: behavior | vulnerability`** discriminates them, with conditional schema fields (R13): behaviour Findings use `state` and `observed | confirmed | refuted | outdated`; vulnerability Findings use severity, classifications and a remediation lifecycle. Findings gain: **classification** (severity, CWE/OWASP/ASVS), **target and evidence refs** (affected Interaction/Observation/Interface ids, HAR exchange hashes), a **stable external key** for the reporting system, and **lifecycle status** that can round-trip (open, fixed, retest-passed, accepted-risk…). |
| F13 | Testing | **Testing and scanning live outside WASMS.** That covers generic scans (fuzzing, injection) and app-specific end-to-end tests in the QA/QE style. WASMS provides: **write-back of Observations and Findings** (with provenance naming the run), **insertion-point hints** on parameters/Shapes (reflected, sink type, injectable, do-not-fuzz), and **external test links** on Interactions and Workflows. Whether TestCases and a check registry belong in the spec is **decided together with the orchestrator design**; the external-test-link hook covers the gap until then. |
| — | Orchestrator | A future **orchestrator**, not the scan engine, runs scans by combining WASMS with an engine and raises Observations and Findings. The engine stays dumb: it receives requests and returns exchanges. |
| — | Machine writes | **Direct writes, governed by provenance and automatic verification** (revised 2026-12-17; replaces "proposed changesets with human review"). Writes from the orchestrator, the Burp importer and LLMs go straight in with provenance and a confidence. A fact becomes **verified** automatically when its evidence is **replayed** and matches its response signature, or when an **independent source corroborates** it (another tester, a scanner run, a separate import). LLM-only inferences never verify themselves. A changeset review queue (per-object ops with field diffs, grouped per import/run/task) is **available but optional**. |

### Tooling

| # | Topic | Decision |
| --- | --- | --- |
| F21 | Core | **The JSON Schemas plus a written lint-rule spec are the contract.** A thin TypeScript `@wasms/core` (types generated from the schemas, loader, validator, linter, signature function) serves the CLI, editor, importers and MCP server. Engines in other languages generate their own types. |
| F22 | Burp | **Offline import first** (HAR/Burp XML into Exchanges, then Interactions, Shapes and Observations, written with provenance and attributed to Principals through AuthScheme `sessionIdentifiers`), **then a Montoya extension** (revised 2026-12-27: the tester suggests what selected traffic shows, a queue holds the suggestions, and a language model or a person processes them; open in Repeater with the State applied). See M8. |
| F23 | LLMs | **An MCP server plus compact views.** Query tools (find interactions, authz matrix, data flow for a Shape) and validated write tools that record provenance (`source: llm`), plus a token-efficient summary format. |
| F24 | Interop | **OpenAPI export** (REST, one-way, lossy) and **OpenAPI import**, the latter marked *documented, not observed*. |
| F25 | Editor | **Grow `apps/explorer` into the editor**, with a small API server over the store and `@wasms/core`. First views: authz matrix, site-map tree, data-flow view, object editor with inline lint, verification status, and an optional changeset review queue. |

### Repo hygiene

Into milestone 0: CI validation, CHANGELOG plus decision records (ADRs), a lint-rules doc with ids, and a git remote.

---

## 2. Milestones

Each milestone ends with something that can be checked. Milestones 1–3 are spec work and are expected to iterate together. **Order confirmed on 2026-12-17: spec first.** Gemini's vertical-slice alternative (lean REST core, then tooling and editor tested on a real app, then other protocols) was considered and not adopted.

**M0: Repo foundation**
- Private git remote.
- CI: validate the schemas, validate the examples (schema + Kind + current lint), run the tests, deploy the explorer.
- `CHANGELOG.md` (back-filled 0.1–0.5 from the docs); `docs/decisions/` with the accepted workflows/roles proposal moved in, plus one ADR per decision above.
- `docs/lint-rules.md`, replacing `schemas/linter-rules.txt`, with rule ids `WASMS-Lnnn` and severities.

**M1: Spec 0.6 structure** (the clean break)
- Type-prefixed ULID ids + slug; child → parent refs (+ `applicableStateRefs`); versioned `$schema` on every document.
- `protocol` + `representation` rename; `schemas/protocols/`.
- Compact required provenance (`origin`, `verified`, `confidence`); structure-only schemas with tiered lint readiness (error / mapped / scan-ready).
- Short Kind/encoding names; a generated `shape.json` dispatcher.
- Expression grammar + `literal` field; Input value sources (variables only for reuse).
- Inline-by-default Shape guidance; navigation fields (`group`, `tags`, `reviewStatus`).
- Seed registries (semantics, standardFlow, Finding names, credential types, Control types).

**M2: Spec 0.6 behaviour**
- Evidence (HAR exchanges); the Observation `response` block and signatures; outputs as named extractions; extended dispositions with `fieldAccess`.
- Interaction signatures (normalised content types, bodyless rule, discriminator) and path-template inference rules.
- Sessions: `establishedBy`, `session` rules, the `computed` source, secret-value expressions. Actor/Context split (Contexts are labels only); `rolesAnyOf`.
- AuthScheme. The `document` protocol with the `client` block.
- Control object (`appliesTo` selectors with stacking, exemptions and bypasses, block signatures, observed rate limits, descriptive client traits).
- Scope excludes, safety levels, do-not-fuzz, Workflow teardown.
- Finding `kind` discriminator and extensions; insertion-point hints; external test links.
- Full GraphQL and SOAP representations.

**M3: Examples that prove it**
- Rewrite `simple-spa` for 0.6, with a login Workflow, `establishedBy`, a denied signature, a WAF/rate-limit Control and a Finding.
- New examples: a GraphQL API, a SOAP service, and an OAuth authorization-code flow through `document` navigations.
- Decision point: any core concept the examples bend goes back into M1/M2.

**M4: `@wasms/core` + CLI**
- Generated types, loader, validator (with dispatcher), linter implementing `docs/lint-rules.md`, Interaction signature function.
- CLI `wasms validate | lint | migrate`; the 0.5 → 0.6 migration of the example.
- `rest-transformer` and the explorer switch to the core types.

**M5: Store, changesets, importers** (done 2026-12-22; verification is offline, [ADR 0026](../docs/decisions/0026-offline-verification-and-write-rules.md))
- SQLite store with revisions; lossless JSON import/export; the evidence store.
- Provenance-driven writes and automatic verification (replay against response signatures, corroboration across sources); an optional changeset review queue.
- Evidence retention policy (samples, size cap, static/binary skip, pinning) and a purge command.
- HAR/Burp XML importer (clustering by signature, Shape inference, session-to-Principal attribution) and OpenAPI import/export.

**M6: LLM access**
- An MCP server over the core and store: query tools, plus validated write tools (provenance `source: llm`, never self-verified). Compact view format.

**M7: Editor** (done 2026-12-20, except the changeset review queue)
- Explorer becomes the editor, with an API server. Authz matrix, site-map tree, data-flow, object editor with lint, verification status, optional changeset review queue. Because the interchange format is ULID-only, the editor (with CLI scaffolding and the Burp extension) is the main authoring path and must make authoring easy.

**M8: Burp extension** (revised 2026-12-27: suggestions replace live sync)

Burp traffic does not map to a model by itself, because the meaning of a request needs context. The tester therefore picks what matters and suggests what it shows. A language model or a person turns each suggestion into model changes later.

1. **Select.** In any Burp tool, the tester picks one or more exchanges, or part of one (a header, a field).
2. **Suggest.** The tester says what it shows and adds a note. "Not sure" is allowed.
3. **Queue.** The suggestion and its exchanges are stored through `wasms serve`. Nothing enters the model.
4. **Process.** A language model (through `wasms mcp`) or a person (in the explorer) takes the item, looks at the existing model, and writes a changeset, asks the tester a question, or declines with a reason.
5. **Trace.** The item keeps the id of its changeset, and the tester sees the result in Burp.

What a suggestion holds:

| Field | Holds |
| --- | --- |
| Exchanges | One or more, in order. For a request changed in Repeater, also the original if Burp has it. |
| Type | Interface, Interaction, Observation, Workflow (the exchanges are its steps), State, Auth Scheme, Shape, Entity, Control, Finding, "not sure" or "follow up" |
| About | An existing object, if the tester chose one |
| Sent as | A State, or unknown |
| Meaning | A disposition, such as `denied` for a 404 that means "not yours" |
| Modified | Whether the tester changed the request, and the Burp tool it came from |
| Note, person, time | |
| Status | `queued`, `claimed`, `question`, `done` (with the changeset) or `declined` (with the reason) |

- **The type is a hint.** One exchange often gives several objects: an Observation needs an Interaction, which needs an Interface. The processor decides.
- **Sent as, Meaning and Modified matter most,** because the traffic does not show them.
- **Code does the mechanical part.** The importer's functions draft the path template, parameters and Shapes for the selected exchanges, and the processor starts from that draft.
- **The queue is separate from the changeset review queue.** That one holds finished document changes, so it comes after this one. The review rule in [m6-plan.md](m6-plan.md#which-writes-wait-for-review) applies to what a processor writes, and what a language model writes stays unverified.
- **Evidence.** The purge must keep the exchanges of an open suggestion, as it does for a pending changeset. Pinning does not suit this, because the store never removes a pin.
- **A claim expires,** so that an interrupted processor does not hold an item.
- **Traffic is untrusted.** The processor gets exchanges marked as captured data. The tester's fields are kept apart from them.

Also in M8: open an Interaction in Repeater with the State applied.

| Needed | From |
| --- | --- |
| A table for suggestions, and purge protection | Store |
| Endpoints to add and list suggestions | `wasms serve` |
| A view of the queue, to process it by hand | Explorer |
| Tools to list, claim and settle suggestions, and `propose_changes` to write the result | M6 (L2). Until then a person processes the queue. |

*Done when:* a tester suggests one Interaction, one denied Observation and one three-step Workflow from Burp, and a language model turns them into a model that passes lint, with each changeset traceable to its suggestion. An Intruder run adds nothing.

Optional, later:

- **Background capture.** Proxy traffic for hosts in a Target Scope is kept as evidence for the processor to look things up, such as the same request sent by another user. It is off by default and never mapped automatically.
- **A connection to [`wasms-constructor`](https://github.com/ryarmst/wasms-constructor/blob/main/docs/design.md).** The extension shows its leads and answers its requests for a code (SMS, for example). Suggestions go to WASMS with or without it. There is one Burp extension for both projects, and it lives in this repository.

**Later:** the orchestrator (engine + WASMS → changesets), and the TestCase/check-registry question.

---

## 3. Resolved follow-up questions (2026-12-17)

| # | Question | Decision |
| --- | --- | --- |
| Q1 | Session attribution in imports | `sessionIdentifiers` on **AuthScheme**. |
| Q2 | Control precedence | **Stack + explicit exemptions**; no implicit overriding. Expressed through `appliesTo` selectors (R4). |
| Q3 | Context references | Observation **`contextRefs[]`** next to `stateRef`; Contexts are labels only in 0.6 (R2). |
| Q4 | Field-level authorization | Observation **`fieldAccess`** block (renamed from `propertyAccess` after R10). |
| Q5 | Changesets | **Provenance plus automatic verification** (replay or corroboration); the review queue is optional. |
| Q6 | Evidence storage | Bodies on disk by hash, with **selective retention** (samples, size cap, skip static/binary, pinning). |
| Q7 | Slugs in interchange JSON | **No: type-prefixed ULIDs only** (R6). Authoring accessibility comes from tools. |
| Q8 | TestCases/check registry | **Decide with the orchestrator design.** |
| Q9 | Computed functions | **Fixed standard set plus named `x-` extensions**, designed to stay extensible. |
| Q10 | Compatibility policy | **1.0 = deployed**; semver and additive-only minors after that. |
| — | Export history | **Never exported**; history stays in the database. |
| — | Export filenames | **Type folder + id only**, plus a generated id → name index. |

The details are folded into the decision log above.
