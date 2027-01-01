# ADR 0038: The model describes the application at a reference address

- Status: Accepted
- Date: 2027-01-01
- Builds on: [ADR 0019](0019-testing-boundary.md) (testing boundary), [ADR 0027](0027-engagements.md) (Engagements)
- Issues: [The-Orchestrator 97](https://github.com/ryarmst/The-Orchestrator/issues/97), [99](https://github.com/ryarmst/The-Orchestrator/issues/99), [77](https://github.com/ryarmst/The-Orchestrator/issues/77)

This record changes no schema. It says what existing members mean.

## Context

One model is used against several deployments: production where it was mapped, staging where it is scanned, a local copy in CI. Tools did this in different ways, and two questions had no written answer:

1. Is the address in the model the address to test?
2. Do a Target Scope's `urlRegex` and `excludes` say what a test may touch?

Read as permission, `urlRegex` makes the model a scope file, and a model mapped on production would permit a scan of production.

## Decision

1. **The model describes the application at a reference address.** A Target Scope's `baseUrl` is where the application was when it was mapped. Evidence and Observations were recorded there.
2. **A tool that tests another deployment rebinds each Target Scope.** It replaces the `baseUrl` of a Target Scope, which it names by `id` or by `name`, and derives the `urlRegex` from the new address: the origin, and the path when the base URL has one. It does not edit the model; the binding belongs to the run. A Target Scope that is not rebound keeps its reference address, and a tool should say so before it sends anything there.
3. **`urlRegex` and `excludes` describe what belongs to the application.** `urlRegex` says which URLs are part of this Target Scope. `excludes` says which of them are dangerous to request in any test. Neither gives permission to test.
4. **Rules that limit a test belong to the Engagement or to the tool.** An Engagement's `inScope` and `outOfScope` say what one test covers ([Engagements](../engagements.md)). Allow and deny rules by host, scheme or port are configuration of the tool that sends requests. A tool should require the target of a run to be stated and not take it from the model alone.
5. **Name a Target Scope by its role**, such as "Shop API" or "Identity provider", not by its address. The name is what a person writes to rebind it, and it stays true when the address changes. `WASMS-L213` (scan-ready) notes a Target Scope whose name is only its host or base URL.
6. **The receiver of outbound Interactions is a Target Scope too** ([ADR 0036](0036-transport-style-direction.md)). Its address is a placeholder, and a tool that listens for those requests rebinds it to its listener.

## Consequences

- No model changes. Three examples already followed the naming rule; two Target Scopes named "… host" are renamed by role.
- A tool may keep its own mapping file from Target Scope to address. WASMS defines no format for it.
- Hosts that differ by tenant (`{tenant}.example.com`) are still not described: one Target Scope has one `baseUrl`. Rebinding covers one tenant at a time. [Issue 77](https://github.com/ryarmst/The-Orchestrator/issues/77) stays open and is listed in [roadmap-1.0.md](../roadmap-1.0.md).

## Alternatives considered

- **Several addresses on a Target Scope**, one per environment. The model would hold a list of deployments that changes more often than the application, and it would still be read as permission.
- **An Environment object type.** It is the tool's binding under another name, and it would put run configuration into the model.
- **`urlRegex` as the scope of a test.** Simple, and it is the reading that makes a production model dangerous.
- **Rebinding by host pattern.** A search and replace over hosts breaks when two Target Scopes share a host with different paths. The `id` and the name are exact.
