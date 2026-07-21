# Overview

WASMS (Web Application Surface Area Specification) describes the externally observable surface of a web application so humans (and later tools) can map, analyze, and exercise it.

## Why not a sitemap or OpenAPI?

Traditional sitemaps list navigational URLs. They do not capture API behavior, context (auth), data effects, or non-page interfaces.

OpenAPI describes intended HTTP API contracts. It is prescriptive, HTTP/REST-centered, and a poor fit for mixed surfaces (GraphQL, Aura, WebSockets, proprietary RPC) or for recording what testers actually observed.

WASMS sits in between: structured like a model you can program against, but authored as observations.

## Design principles

1. Prefer composition over deep inheritance.
2. Keep objects small; complexity comes from relationships.
3. Keep the core ontology transport-agnostic; confine protocol terms to Forms.
4. Give every object a stable id and description.
5. Separate **what happens** (Interaction) from **how it is encoded** (Form representation).
6. Bind wire data to a conceptual Data Model for data-flow analysis.
7. Record behavioral Findings (CORS, CSRF posture, etc.) with provenance.
8. Prefer explicit, self-contained objects over inheritance/merge. States are referenced, not cascaded.

## Multi-file graph

Shared objects (especially Technologies, and often Entities/Value Sets) are referenced by id, optionally with a local `uri` for file resolution:

```json
{
  "id": "library:technology:nginx",
  "uri": "../../libraries/technologies/nginx.json"
}
```

A typical application tree:

```
apps/acme-shop/
  application.json
  environments/
    production.json
  data-model/
    data-model.json
    entities/
      user.json
      order.json
  value-sets/
    order-status.json
  states/
    admin.json
  interfaces/
    rest-api/
      interface.json
      interactions/
        create-order.json
        login.json
    graphql-api/
      interface.json
      interactions/
        ...
libraries/
  technologies/
    nginx.json
```

## State, not inheritance

Ambient conditions (principal/role, applied headers and cookies) are captured as **State** objects. There is no Application → Interface → Interaction cascade and no merge: each State is fully specified and referenced explicitly. Shared States (e.g. an `admin` principal) are defined once at Application scope and referenced from multiple Interfaces.

Details: [state.md](state.md).

## Environments

An Interface is bound to exactly **one** Environment via `environmentRef`. The same surface exposed in a second Environment (staging, a different region) is a separate Interface. A Target's `urlRegex` is the scope filter; its `baseUrl` is the authoritative origin used to construct concrete requests.

## Executable interactions

An Interaction’s `representation` carries enough Form-specific detail to build a real invocation (for REST: method, path template, parameter locations and types). Combined with the Environment Target `baseUrl` and the referenced State's request headers/cookies, a graph can construct a concrete request — except where a required value can only come from a prior step (e.g. a server-assigned id), which is deferred to Workflows. Concrete values are not required; parameters declare shape and Data Model bindings.

Behavioral variants (different results under different States or inputs) are captured as multiple `observations` on the same Interaction, each with a `disposition` (allowed/denied/…). Reading `stateRef` + `disposition` across Interactions yields an authorization matrix.
