# WASMS 0.6 Documentation

WASMS describes the externally observable surface of a web application or API as a graph of small JSON documents.

These guides cover **version 0.6.0**. Most examples come from the bundled Acme Store app in [`examples/simple-spa`](../examples/simple-spa), with long ULIDs shortened (for example, `int_01M8…0W`) where the full value would only add noise.

---

## 1. Start Here

New to WASMS? Read these three pages in order:

1. **[Overview](overview.md)** — Why WASMS exists, core principles, and how the pieces fit together.
2. **[Object Model (Ontology)](ontology.md)** — Every object type, grouped by role, plus a quick "which object should I use?" cheat sheet.
3. **[Authoring Guide](authoring.md)** — Step-by-step walkthrough for mapping an application and checking it with the CLI.

---

## 2. Core Reference

### Mapping the Attack Surface
- **[Identifiers, References & Files](identifiers.md)** — Type-prefixed ULIDs, child-to-parent links, `$schema`, provenance, and export folder layout.
- **[Protocols & Interactions](protocols.md)** — Modeling `rest`, `graphql`, `soap`, `websocket`, and `document` (browser/SPA) surfaces, plus Interaction deduplication signatures.
- **[Observations](observations.md)** — Recording per-actor behavior: inputs, responses, recognition signatures, extracted outputs, dispositions, and field-level authorization.
- **[Expressions & Value Sources](expressions.md)** — How inputs get their values (`literal`, `expression`, `computed`, `roleRelative`, `fuzz`, …) without ever mixing raw data with runtime templates.

### Actors, Sessions & Multi-Step Flows
- **[Roles & Principals](roles-and-principals.md)** — Authorization labels, concrete test users, credential handles, and resource ownership for IDOR testing.
- **[States, Sessions & Contexts](state.md)** — Connecting actors to live sessions via login Workflows, handling expiry/re-auth, and tagging orthogonal Contexts.
- **[Auth Schemes](auth-schemes.md)** — Authentication mechanisms, OAuth 2.0 / OIDC metadata, and session-carrier rules for traffic attribution.
- **[Workflows](workflows.md)** — Executable multi-step sequences (login, checkout, OAuth), criteria, branching, and teardown.
- **[Criteria](criteria.md)** — The grammar of `simple`, `regex`, `jsonpath` and `xpath` conditions used by signatures, session checks and Workflows.

### Data & Semantics
- **[Shapes, Kinds & Encodings](shapes.md)** — Describing scalar and structured values, inline-by-default vs. standalone Shapes, and wire encodings.
- **[Data Model & Data Flow](data-model.md)** — Grouping Shapes into business Entities and tracing values from outputs to inputs.

### Defences, Conclusions & Proof
- **[Controls](controls.md)** — Recording WAFs, rate limiters, bot defences, selectors, exemptions, and observed bypasses.
- **[Technologies](technologies.md)** — Servers, frameworks and parsers: what gave them away and where they apply.
- **[Findings](findings.md)** — Recording behavioral posture facts (`behavior`) and reportable security issues (`vulnerability`).
- **[Engagements](engagements.md)** — One test's dates and scope, kept apart from the model it covers.
- **[Evidence](evidence.md)** — Content-addressed HAR 1.2 exchanges, optional redaction, and retention rules.

---

## 3. Tooling, Quality & Upgrades

- **[Map an application with an agent](agent-mapping.md)** — Three ways to have a language model build a model: any MCP client, Claude Code with a skill, or files only.
- **[Validation](validation.md)** — How structural JSON Schemas and the tiered graph linter work together (CLI and `@wasms/core` API).
- **[Lint Rules Reference](lint-rules.md)** — Complete catalog of `WASMS-L001`–`WASMS-L208` across `error`, `mapped`, and `scan-ready` tiers.
- **[Materialization](materialization.md)** — Turning Interactions into engine-neutral request templates for scanners, with locators for every value.
- **[Migrating from 0.5](migration-0.5.md)** — Using `wasms migrate` and a side-by-side summary of 0.5 → 0.6 changes.

---

## 4. Background & Rationale

- **[Examples](../examples/README.md)** — Four complete reference models (`simple-spa`, `graphql-api`, `soap-service`, `oauth-flow`).
- **[Roadmap to 1.0](roadmap-1.0.md)** — What 1.0 will promise, what is settled, and what is still open.
- **[Architecture Decision Records](decisions/README.md)** — The design rationale behind 0.6's decisions (ADRs 0001–0021).
- **[Changelog](../CHANGELOG.md)** — Version history and compatibility policy.
