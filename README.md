# WASMS — Web Application Surface Mapping Specification

**WASMS** is an open JSON format for capturing what a web application or API *actually* exposes and how it behaves for different users.

Unlike OpenAPI (which describes an **intended** API contract), WASMS is **observational**: it records what you saw during testing and traffic analysis—for example, that an admin gets `200 OK` on `/orders/{orderId}`, Customer A gets `404 Not Found` on Customer B's order, login is protected by a 5 req/min IP rate limit behind a Cloudflare WAF, and sessions come from a specific login flow.

That shared surface map lets:
- **Human testers** see authorization coverage at a glance and carry knowledge from one engagement to the next.
- **Scanning engines** know where to inject, what not to touch, how to maintain sessions, and how to tell *allowed* from *denied*.
- **Language models** query and extend the surface through structured tools instead of guessing from raw proxy logs.

> **Status:** Version **0.6.0** (pre-release). Version 0.6 is a clean break from 0.5—see the [CHANGELOG](CHANGELOG.md) and [0.5 → 0.6 migration guide](docs/migration-0.5.md). What 1.0 will promise and what is still open: [roadmap to 1.0](docs/roadmap-1.0.md).

---

## What a WASMS Model Gives You

Here is the kind of authorization coverage view WASMS generates directly from a model (`npx wasms matrix examples/simple-spa`):

| Interaction | Anonymous | Customer A | Customer B | Admin |
| --- | --- | --- | --- | --- |
| **Get order** (`GET /orders/{orderId}`) | `denied` | `allowed, denied` | `denied` | `allowed` |
| **Delete user** (`DELETE /users/{userId}`) | `denied` | `denied` | `UNTESTED` | `allowed` |
| **Home page** (`GET /`) | `allowed` | `-` | `-` | `-` |

## Core Concepts in 30 Seconds

- **Small, independent JSON files:** Every object has a stable, type-prefixed ULID (`int_01M8…`, `shp_01M8…`). Children point up to parents (`interfaceRef`, `applicationRef`)—parents never maintain duplicate lists of children.
- **Multi-protocol surfaces:** An **Interface** declares a protocol (`rest`, `graphql`, `soap`, `websocket`, `document`); its **Interactions** capture individual capabilities identified by a canonical per-protocol signature.
- **Behaviour per actor:** Each **Observation** records what happened when one **State** (an actor with a session) sent specific inputs—capturing the response, how to recognize it (`signature`), field-level access, and a `disposition`.
- **No secrets in the model:** Passwords and tokens are referenced by secret-store handle (`$secrets.acme-store/customer-a`) or produced at run time by login **Workflows**. Captured **evidence** (HAR 1.2 exchanges) is stored as captured, or redacted when the importer asks, and addressed by `sha256`.
- **Defences & conclusions:** **Controls** record WAFs, rate limiters, and bot detection; **Findings** record both behavioral facts and vulnerabilities.
- **Draft-friendly validation:** JSON Schemas check structure only (so rough drafts and raw imports always save); a tiered **linter** (`error` / `mapped` / `scan-ready`) tells you what is broken vs. what still needs mapping.

---

## Quick Start

Requires **Node.js 22+**.

```bash
# Install dependencies, build all packages, and run the test suite
npm install
npm run build && npm test

# Validate schemas and lint all four reference examples
npm run validate && npm run lint

# Print the authorization matrix for the Acme Store example
npx wasms matrix examples/simple-spa

# Look for likely problems: privilege inversions, untested state changes, stale evidence
npx wasms analyze examples/simple-spa

# Launch the interactive browser explorer
npm run dev

# Start a model folder of your own, ready for the checks above
npx wasms init my-workspace/shop --name "Shop" --url https://shop.example.test

# Edit model folders in the explorer, saving to disk (prints a sign-in address)
npx wasms serve my-workspace
```

---

## Repository Map

| Path | What's inside |
| --- | --- |
| [schemas/](schemas/wasms.json) | JSON Schema (Draft 2020-12) definitions, versioned at `https://wasms.dev/schemas/0.6/` |
| [registry/](registry/) | Controlled vocabularies (semantics, finding codes, control types…), `object-types.json` and `protocols.json` |
| [examples/](examples/README.md) | Four complete models: `simple-spa`, `graphql-api`, `soap-service`, `oauth-flow` |
| [packages/core/](packages/core/) | `@wasms/core`: types, IDs, validator, graph index, linter, signatures, expressions, Criteria, computed functions, evidence, migration |
| [packages/cli/](packages/cli/) | `@wasms/cli`: the `wasms` command (`init`, `validate`, `lint`, `analyze`, `matrix`, `materialize`, `index`, `migrate`, `new-id`, `rules`, `serve`, `store`, `evidence`, `import`, `export`, `verify`, `mcp`) |
| [packages/store/](packages/store/README.md) | `@wasms/store`: the SQLite model store, with changesets, document history, revert, evidence and lossless folder import and export (`wasms store`) |
| [packages/import/](packages/import/README.md) | `@wasms/import`: HAR, Burp XML and OpenAPI importers that turn captured traffic or a spec into a changeset (`wasms import`), and OpenAPI export (`wasms export openapi`) |
| [packages/mcp/](packages/mcp/README.md) | `@wasms/mcp`: an MCP server for language models: search, authorization matrix, data flow, sample requests, and changes to models in a store (`wasms mcp`) |
| [packages/materialize/](packages/materialize/README.md) | Turns Interactions into engine-neutral request templates with a locator for every value, and writes them as raw HTTP or cURL ([docs/materialization.md](docs/materialization.md)) |
| [test-vectors/](test-vectors/README.md) | Language-neutral cases for Criteria, expressions, computed functions and evidence hashing |
| [apps/explorer/](apps/explorer/README.md) | React explorer and editor: Surface Table, graph, authorization matrix, request composer, validator; edits saved in the browser or, with `wasms serve`, to model folders |
| [agent/](docs/agent-mapping.md) | Files to give an agent that maps an application: a Claude Code skill, an example `.mcp.json`, and the authoring rules for writing a model folder by hand |
| [docs/](docs/README.md) | Human-readable specification, authoring guide, lint rules, and architecture decision records |
| [scripts/generate.mjs](scripts/generate.mjs) | Generates ID patterns, the Shape Kind dispatcher, the schema catalog, and embedded bundles |
| [notes/](notes/README.md) | Current status, plans, the work log and archived reviews (non-normative) |

---

## Where to Go Next

- **New to WASMS?** Start with the [Documentation Index](docs/README.md) or [Overview](docs/overview.md).
- **Want to explore a live model?** Open the [hosted Explorer](https://ryarmst.github.io/Web-Application-Surface-Area-Specification/), run `npm run dev` to start the [WASMS Explorer](apps/explorer/README.md) locally, or browse the [Examples](examples/README.md).
- **Ready to map an app?** Follow the step-by-step [Authoring Guide](docs/authoring.md), or [map it with an agent](docs/agent-mapping.md).
