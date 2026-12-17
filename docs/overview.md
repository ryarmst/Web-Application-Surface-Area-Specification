# Overview

WASMS (Web Application Surface Mapping Specification) records what a web application or API exposes and how it behaves for different users. A WASMS model is built from testing evidence (proxy traffic, documentation, manual exploration, scanner runs), not from the application's intended contract, so it can say "an admin gets 200 here and a customer gets 404" as well as "this endpoint takes an `orderId`".

A model is used by:

- **testers**, to see coverage (the authorization matrix) and replay requests in the right session;
- **scanning engines**, which need to know where to inject, what to avoid, and what a denied response looks like;
- **language models**, through compact query tools;
- **importers**, which build and extend the model from Burp, HAR and OpenAPI.

## Principles

1. **Small documents linked by id.** Every object is its own JSON document with a type-prefixed ULID. Children point to parents; nothing lists its children.
2. **Behaviour is recorded per actor.** An Interaction is a capability; each Observation records what happened when one State (an actor with a session) used it.
3. **Facts carry their provenance.** Every document says whether it was observed, documented, inferred or entered by hand, whether it has been verified, and how confident the source is.
4. **Secrets never enter the graph.** Credentials are referenced by handle (`$secrets.acme-store/customer-a`), sessions are produced by Workflows at run time, and evidence is redacted at ingest.
5. **Schemas check structure, the linter checks completeness.** A raw import always saves; the linter reports what is broken and what is missing.
6. **Testing happens elsewhere.** WASMS describes the target. Scanners and test orchestrators read it and write Observations and Findings back.

## How the pieces fit

```text
Application
├── Target Scope ── Interface ── Interaction ── Observation (per State)
│                       │                         ├── inputs, response, outputs
│                       │                         └── disposition, field access, evidence
│                       └── Auth Scheme
├── State (actor + session) ── Principal ── Role
│      └── established by ── Workflow ── steps over Interactions
├── Context (tenant, MFA, …)
├── Shape / Entity (data and data flow)
├── Control (WAF, rate limiter, …)
└── Finding (behaviour or vulnerability)
```

[Ontology](ontology.md) describes each object.

## Status

0.6 is a pre-release. Compatibility may break until 1.0, which marks the first real deployment ([ADR 0004](decisions/0004-versioning.md)). The canonical store (SQLite), importers, MCP server, editor and Burp extension are planned milestones; today the repository ships the schemas, registries, examples, the `@wasms/core` library, the `wasms` CLI, a REST request transformer and a read-only explorer.
