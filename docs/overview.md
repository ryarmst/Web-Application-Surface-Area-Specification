# Overview

**WASMS** (Web Application Surface Mapping Specification) is a structured JSON format for recording what a web application or API exposes and how it actually behaves for different users.

## Why WASMS Exists

Security testers spend enormous effort understanding how an application works—which endpoints exist, what roles can reach them, how sessions are established, which parameters carry object IDs, and where WAFs or rate limits sit. Usually that knowledge stays trapped in raw proxy histories and throwaway notes, and gets lost as soon as the engagement ends.

Meanwhile, specifications like **OpenAPI** describe an *intended* developer contract. They don't tell you that:
- `GET /orders/{orderId}` returns `404` (not `403`) when Customer A requests Customer B's order;
- `/graphql` returns HTTP `200` with `errors[0].extensions.code == "FORBIDDEN"` on restricted fields;
- `POST /auth/login` is rate-limited to 5 requests per minute per IP behind Cloudflare;
- `DELETE /users/{userId}` is destructive and must not be fuzzed automatically.

WASMS captures those observed facts in a clean, tool-friendly graph so that:
- **Testers** can inspect authorization coverage (the authorization matrix), onboard quickly, and reuse knowledge on retests.
- **Scanning engines** know where to inject, what to avoid, how to keep sessions alive, and how to recognize an *allowed* vs. *denied* response.
- **Language models** can query and extend the surface safely through structured tools.
- **Importers** can build and update the model from Burp, HAR captures, and OpenAPI specs.

---

## How the Pieces Fit Together

Every WASMS model describes **one Application** as a connected graph of small documents:

```text
Application ("Acme Store")
├── Surface (what is exposed?)
│   └── Target Scope (https://api.acme-store.test + excludes)
│       └── Interface (protocol: rest | graphql | soap | websocket | document)
│           ├── Auth Scheme (bearer-token, oauth2, session-cookie…)
│           └── Interaction (GET /orders/{orderId})
│               └── Observation (State + Inputs → Response + Disposition + Evidence)
│
├── Actors & Flows (who is calling, and how?)
│   ├── Role (Customer, Admin) ── Principal (Alice, Bob + credential handle + owned IDs)
│   ├── State (Customer A session) ── establishedBy ── Workflow (Log in)
│   └── Context (optional label: EU tenant, MFA enrolled)
│
├── Data (what values move across the app?)
│   └── Shape (Order id, Profile, inline params) ── Entity (User, Order)
│
└── Defences & Takeaways (what pushed back, and what did we learn?)
    ├── Control (Cloudflare WAF, Login rate limit)
    ├── Technology (React, Express, body-parser)
    ├── Finding (behavioral note or vulnerability)
    ├── Engagement (one test's dates and scope)
    └── Evidence (sha256-addressed HAR 1.2 exchanges)
```

### A Concrete Walkthrough

Imagine mapping `GET /orders/{orderId}` in the Acme Store:
1. You create an **Interaction** describing `GET /orders/{orderId}` on the REST **Interface**, marking `safety: "safe"`.
2. You attach **Observations**—one per test scenario:
   - **Customer A** requesting their *own* order (`roleRelative: self`) → `200 OK`, `disposition: "allowed"`.
   - **Customer A** requesting *another customer's* order (`roleRelative: other`) → `404 Not Found` matching `"not_found"`, `disposition: "denied"`, linked to a redacted HAR **Evidence** exchange.
   - **Admin** requesting *any* order → `200 OK`, `disposition: "allowed"`.
   - **Anonymous** → `401 Unauthorized`, `disposition: "unauthenticated"`.
3. Because Customer A's **State** points to the login **Workflow** via `establishedBy`, any tool can see how to obtain a fresh Bearer token (`Bearer {$session.accessToken}`) without a single real credential ever touching the JSON files.

---

## Design Principles

1. **Small documents, one-way links.** Every top-level object is its own JSON file with a permanent, type-prefixed ULID (`int_01M8…`). Children point to parents (`interfaceRef`, `applicationRef`); parents never maintain redundant lists of children.
2. **Behavior is recorded per actor.** An Interaction describes *what* a capability is; its Observations describe *what happens* when different States call it.
3. **Facts carry epistemic provenance.** Every document records whether it was `observed`, `documented`, `inferred`, or `manual`, along with `verified` and `confidence`—so automated imports and LLM guesses are never confused with confirmed traffic.
4. **Secrets never enter the graph.** Passwords and API keys live in external secret stores (`$secrets.<handle>`), and sessions are produced dynamically by Workflows. Captured HTTP traffic is evidence, not model: it is stored as captured unless the importer asks for redaction ([ADR 0022](decisions/0022-evidence-redaction-optional.md)).
5. **Schemas check structure; the linter checks completeness.** Drafts and raw imports always pass JSON Schema validation so you never have to invent filler descriptions just to save your work. The linter reports readiness across three levels: `error`, `mapped`, and `scan-ready`.
6. **Testing lives outside WASMS.** WASMS describes the target surface. Scanning engines and test orchestrators consume WASMS models and write back new Observations and Findings.

---

## Project Status

WASMS **0.6.0** is a pre-release specification—breaking changes remain allowed until **1.0** marks the first production deployment ([ADR 0004](decisions/0004-versioning.md)).

- **Available today:** 0.6 JSON Schemas and controlled registries, four complete multi-protocol reference examples, `@wasms/core`, the `wasms` CLI, `@wasms/rest-transformer`, `@wasms/materialize`, the `wasms analyze` heuristics, the browser Explorer (`apps/explorer`), which edits models in the browser or, under `wasms serve`, in model folders or a store, and the store and importers: `@wasms/store` (a SQLite store with changesets, revision history, a review queue and evidence retention), `@wasms/import` (HAR, Burp XML and OpenAPI import, OpenAPI export) and offline `wasms verify`. `wasms mcp` lets a language model query a model and change one in a store ([packages/mcp](../packages/mcp/README.md)).
- **Planned next:** the rest of LLM access (M6: writing, mapping traffic, discovery) and a Burp Montoya extension (M8). See [TODO.md](../TODO.md).

---

**Next:** [Object Model (Ontology)](ontology.md) — see every object type and when to use each one.
