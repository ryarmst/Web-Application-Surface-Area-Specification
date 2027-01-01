# Engagements

An **Engagement** (`eng_`) records one test of the Application: its dates and what it may cover. A model is reused and developed over time, while scope changes with each test, so scope lives here and not on the objects being tested.

- An Engagement points at the model. Nothing in the model points back.
- One model can hold several Engagements, such as last year's test and this year's retest.
- Engagements are optional. Without one, everything counts.

## Scope rules

`inScope` and `outOfScope` are lists of rules. Each rule selects Interactions with one or more of these fields, and an Interaction matches when **any** of them names it:

| Field | Selects |
| --- | --- |
| `groups` | Interactions with one of these `group` values |
| `targetScopeRefs` | Everything on these Target Scopes |
| `interfaceRefs` | Everything on these Interfaces |
| `interactionRefs` | These Interactions |
| `urlPattern` | Interactions whose URL (base URL plus path), or path alone, matches this regular expression |

URLs are not always enough: every GraphQL operation shares one URL, so select those by `groups` or `interactionRefs`. `reason` records why a rule exists.

The rules are applied in this order:

1. An Interaction that matches an `outOfScope` rule is out of scope.
2. With no `inScope` rules, everything else is in scope.
3. Otherwise, an Interaction is in scope when it matches an `inScope` rule.

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/engagement.json",
  "id": "eng_01J…",
  "applicationRef": "app_01J…",
  "name": "Customer portal test",
  "startsOn": "2026-12-07",
  "endsOn": "2026-12-18",
  "outOfScope": [
    { "groups": ["Administration"], "reason": "Administration is tested separately." },
    { "urlPattern": "/payments/", "reason": "The payment provider did not agree to testing." }
  ],
  "provenance": { "origin": "manual", "verified": true, "confidence": 1 }
}
```

## How scope is used

Scope is worked out from the rules when it is needed and is never written to an Interaction. `scopeOf` in `@wasms/core` gives the answer for one Interaction, and `authzCells(graph, engagement)` marks the untested State and Interaction pairs an Engagement leaves out as `out-of-scope`. Observations already recorded still show.

In the explorer, choose an Engagement in the Matrix, Surface or Graph. The MCP `matrix` tool takes an `engagement`.

## Addresses and scope rules

The model describes the application at a **reference address**: each Target Scope's `baseUrl` is where the application was when it was mapped ([ADR 0038](decisions/0038-addresses-and-scope-rules.md)).

- **Testing another deployment.** A tool rebinds each Target Scope for the run: it replaces the `baseUrl` of a Target Scope named by `id` or `name`, and derives `urlRegex` from the new address. The model is not edited.
- **What `urlRegex` and `excludes` mean.** They describe what belongs to the application and which of its URLs are dangerous to request. They do not say what may be tested.
- **Where limits on a test go.** In an Engagement's `inScope` and `outOfScope`, and in the configuration of the tool that sends requests (for example its allow and deny rules by host). A tool should have the target of a run stated, and not take it from the model alone.
- **Names.** Name a Target Scope by its role ("Shop API", "Identity provider", "Webhook receiver"), not by its host. `WASMS-L213` notes a name that is only the address.
- **Receivers.** The Target Scope of outbound Interactions stands for the party the application calls. A tool that listens for those requests rebinds it to its listener ([Protocols](protocols.md#direction-requests-the-application-sends)).

One Target Scope has one `baseUrl`. Hosts that differ by tenant are not described yet ([roadmap](roadmap-1.0.md)).

## Scope is not safety

A Target Scope's `excludes` lists URLs that are dangerous to request in any test, such as `/logout`. An Engagement's `outOfScope` lists what one test leaves out. Tools that send requests should respect both.

WASMS does not block anything: it sends no requests ([ADR 0019](decisions/0019-testing-boundary.md)).
