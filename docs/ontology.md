# Object Model (Ontology)

A WASMS model is made of **16 top-level document types**, **1 nested type** (`Observation`), and **content-addressed Evidence** files.

You do **not** need to use every type on day one. Most models start with just an **Application**, a **Target Scope**, an **Interface**, a few **Interactions**, and **States**—then add Shapes, Entities, Workflows, Controls, and Findings as you learn more.

---

## Quick Decision Guide: "Which Object Should I Use?"

| Question you are trying to answer | Use this object |
| --- | --- |
| *"What app am I testing?"* | **Application** |
| *"What server, framework or parser does this run on?"* | **Technology** |
| *"What host/origin is the app on, and what URLs are dangerous to request?"* | **Target Scope** |
| *"Is this a REST API, GraphQL endpoint, SOAP service, or HTML site?"* | **Interface** |
| *"What specific endpoint, query, mutation, or form post exists?"* | **Interaction** |
| *"What happened when User A called this endpoint with Input X?"* | **Observation** *(nested inside Interaction)* |
| *"What does this value look like (UUID, JWT, JSON object, Base64)?"* | **Shape** *(inline by default; standalone when shared)* |
| *"What business concept (User, Order, Invoice) does this ID belong to?"* | **Entity** |
| *"What authorization levels exist?"* vs. *"Which test account am I using?"* | **Role** vs. **Principal** |
| *"What active session/headers do requests carry for this actor?"* | **State** |
| *"Does a non-header condition hold (tenant, MFA enrolled, feature flag)?"* | **Context** *(label only)* |
| *"How does this app authenticate (OAuth 2.0, Bearer, cookies)?"* | **Auth Scheme** |
| *"How do I chain steps together (log in, checkout, refresh token)?"* | **Workflow** |
| *"Is a WAF, rate limiter, or bot defence blocking or throttling traffic?"* | **Control** |
| *"What behavioral posture or security vulnerability did I conclude?"* | **Finding** |
| *"What does this test cover, and what does it leave out?"* | **Engagement** |
| *"Where is the actual redacted HTTP request/response proving this?"* | **Evidence** *(HAR 1.2 exchange by `sha256`)* |

---

## 1. The Surface (What Is Exposed)

- **Application (`app_`)** — The root of the graph (exactly one per model). Holds the app's name, description.
- **Target Scope (`tgt_`)** — A reachable network origin. `urlRegex` defines which URLs belong to it, `excludes` lists URL patterns that are dangerous in any test (like `/logout`), and `baseUrl` is used to build concrete requests. The address is the one the application was mapped at; a tool that tests another deployment rebinds it, so name a Target Scope by its role ([Engagements](engagements.md#addresses-and-scope-rules)).
- **Interface (`ifc_`)** — One protocol surface on one Target Scope (`rest`, `graphql`, `soap`, `websocket`, `document`, or an `x-` extension). Declares accepted `authSchemeRefs`, expected authorization-matrix columns (`applicableStateRefs`), and `defaultSignatures` for common responses (such as `403` = denied). A `document` Interface also carries a `client` block describing SPA routes, storage, CSP, `postMessage` handlers, and DOM sinks. See [Protocols & Interactions](protocols.md).
- **Interaction (`int_`)** — One capability on an Interface, described by a protocol-specific `representation` (for REST: method, path template, parameters). Carries scanner guidance (`safety`, `doNotFuzz`), `preconditions`, human navigation fields (`group`, `tags`), `externalTests`, and its `observations`.
- **Observation (`obs_`, nested)** — One behavioral variant of an Interaction: which `stateRef` ran it, what inputs were sent, what `response` came back (including recognition `signature` criteria), named `outputs`, `outcomes`, `fieldAccess` (BOPLA / mass assignment), `disposition`, and `evidence`. See [Observations](observations.md).

## 2. Actors & Sessions (Who Is Acting)

- **Role (`rol_`)** — A flat authorization label (e.g., `Customer`, `Admin`) with optional `entitlements`.
- **Principal (`prn_`)** — A concrete test user (e.g., *Alice*, *Bob*) with Roles, a credential handle (`secretRef`—never a raw password), and `owns` (the Entity IDs this user owns, powering automated IDOR probes). See [Roles & Principals](roles-and-principals.md).
- **State (`st_`)** — A complete, self-contained actor session: optional Principal and Roles, `authSchemeRef`, the login Workflow (`establishedBy`), session expiry/refresh rules (`session`), and ambient `request.inputs` (headers/cookies added to every request). States are never merged or inherited.
- **Context (`ctx_`)** — A lightweight, label-only orthogonal condition (e.g., `dimension: "mfa", value: "totp"` or `dimension: "tenant", value: "eu"`). Contexts never inject headers or cookies. See [States, Sessions & Contexts](state.md).
- **Auth Scheme (`auth_`)** — Describes how authentication works: scheme type, `sessionIdentifiers` (which header/cookie lets importers attribute traffic to Principals), `loginWorkflowRef`, and OAuth 2.0 / OIDC metadata. See [Auth Schemes](auth-schemes.md).

## 3. Data & Business Meaning

- **Shape (`shp_`)** — Describes a single value: its `kind` (`string`, `uuid`, `jwt`, `json-object`, …), wire `encodings`, `semantic` label, and `tracking` (`essential`, `secret`, or `ignore`). Shapes are **inline by default**; promote a Shape to a standalone `shp_` document when it is reused or serves as a data-flow join key (`orderId`, `accessToken`). See [Shapes, Kinds & Encodings](shapes.md).
- **Entity (`ent_`)** — An optional business object (`User`, `Order`, `Invoice`) whose fields reference standalone Shapes and whose `relationships` link to other Entities. See [Data Model & Data Flow](data-model.md).

## 4. Multi-Step Behavior

- **Workflow (`wf_`)** — An Arazzo-inspired ordered sequence of steps over Interactions (or nested Workflows), with parameter bindings, `successCriteria`, control flow (`end`, `goto`, `retry`), and `teardown`. Login Workflows establish States (`producesStates`). See [Workflows](workflows.md).

## 5. Defences, Conclusions & Proof

- **Control (`ctl_`)** — Middleware that alters traffic: WAFs, rate limiters, bot detection, CDNs, gateways, or auth proxies. Attaches via explicit `appliesTo` selectors, stacks cleanly, and supports explicit `exemptions`, `blockSignature`, measured `rateLimits`, and observed `bypasses`. See [Controls](controls.md).
- **Technology (`tec_`)** — A product the Application is believed to use, such as a server, framework or parser. `indicators` say what gave it away and where; `appliesTo` says where it is believed to be used. See [Technologies](technologies.md).
- **Finding (`fnd_`)** — A conclusion linked to one or more `targetRefs` and `evidence`. Split cleanly by `kind`: `behavior` (how the app handles something, good or bad) or `vulnerability` (severity, CWE/OWASP/ASVS, remediation, and `externalKey` for issue-tracker sync). See [Findings](findings.md).
- **Evidence (`sha256:…`)** — A redacted, trimmed HAR 1.2 HTTP exchange stored outside the core graph under `evidence/<hex>.json` and referenced by content hash. See [Evidence](evidence.md).

## 6. Tests

- **Engagement (`eng_`)** — One test of the Application: its dates and its `inScope` and `outOfScope` rules. Scope belongs to a test, not to the model, so nothing refers to an Engagement. See [Engagements](engagements.md).

---

## Reference Table: All Object Types

Every top-level document carries `$schema`, `id`, `name`, and `provenance` ([Identifiers, References & Files](identifiers.md)). Every type except `Application` and `Interaction` points directly to its Application via `applicationRef`.

| Type | ID Prefix | Schema | Parent Reference | Export Location |
| --- | --- | --- | --- | --- |
| Application | `app_` | `core/application.json` | *(root)* | `application.json` |
| Target Scope | `tgt_` | `core/target-scope.json` | `applicationRef` | `target-scopes/` |
| Interface | `ifc_` | `core/interface.json` | `applicationRef`, `targetScopeRef` | `interfaces/` |
| Interaction | `int_` | `core/interaction.json` | `interfaceRef` | `interactions/` |
| Observation | `obs_` | `core/observation.json` | *(nested in Interaction)* | *(inline)* |
| Shape | `shp_` | `core/shape.json` | `applicationRef` | `shapes/` |
| Entity | `ent_` | `core/entity.json` | `applicationRef` | `entities/` |
| State | `st_` | `core/state.json` | `applicationRef` | `states/` |
| Context | `ctx_` | `core/context.json` | `applicationRef` | `contexts/` |
| Role | `rol_` | `core/role.json` | `applicationRef` | `roles/` |
| Principal | `prn_` | `core/principal.json` | `applicationRef` | `principals/` |
| Auth Scheme | `auth_` | `core/auth-scheme.json` | `applicationRef` | `auth-schemes/` |
| Workflow | `wf_` | `workflows/workflow.json` | `applicationRef` | `workflows/` |
| Control | `ctl_` | `core/control.json` | `applicationRef` | `controls/` |
| Technology | `tec_` | `core/technology.json` | `applicationRef` | `technologies/` |
| Finding | `fnd_` | `core/finding.json` | `applicationRef` | `findings/` |
| Engagement | `eng_` | `core/engagement.json` | `applicationRef` | `engagements/` |

---

**Next:** [Identifiers, References & Files](identifiers.md) — how IDs, links, provenance, and files work on disk.
