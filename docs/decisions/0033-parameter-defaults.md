# ADR 0033: A parameter can carry a default value

- Status: Accepted
- Date: 2027-01-01
- Builds on: [ADR 0010](0010-expressions-and-value-sources.md) (value sources), [ADR 0024](0024-request-templates.md) (request templates)
- Issue: [The-Orchestrator 86](https://github.com/ryarmst/The-Orchestrator/issues/86)

## Context

The values of a request were only in Observations. An Interaction says which parameters a request has and what Shape each takes. An Observation's `inputs` say what one State sent. A request could be built with working values only from an Observation.

An Interaction without an Observation that got through could therefore not be sent or tested. That is the usual state of an Interaction that comes from documentation such as an OpenAPI file, and of one that was only ever seen denied. A tool had to invent values from the Shapes, or keep them outside the model.

## Decision

**Every parameter definition can have a `default`.** This covers HTTP parameters (`rest`, `document`, GraphQL `headers`), GraphQL `variables` and `arguments`, SOAP `parameters` and WebSocket `parameters`. A `default` is a value source with exactly one of `literal`, `expression`, `computed`, `roleRelative` and `generated`:

```json
{ "name": "orderId", "in": "path", "presence": "required", "shapeRef": "shp_…", "entityRef": "ent_…", "default": { "roleRelative": { "ownership": "self" } } }
```

**A default is a value that makes a normal, working request.** It is not evidence. It says nothing about what any State gets. It is a statement by the modeller, with the provenance of the Interaction.

**The sources are defined once.** `schemas/meta/value-source.json` holds the definitions. `core/variable.json` now refers to them and accepts what it accepted before. `fuzz`, `external` and `variable` are not allowed in a default: the first two are not a working value, and a Variable belongs to an Observation.

**Materialization uses defaults only when no Observation is given.** `materialize` without `observationId` fills each declared parameter from its `default`. The State still supplies its own inputs and the session. The template says what it rests on in `source.basis`: `observation` or `defaults`. A slot filled from a default has `value.fromDefault: true`. A required parameter without a default, and without a value from the caller, is reported with the diagnostic `no-default`. A path parameter counts as required.

With an Observation nothing changes. A parameter that the Observation does not supply stays without a value, because the Observation records what was sent.

**Lint.** `WASMS-L022` (error) reports a literal default that does not fit the parameter's Shape. `WASMS-L011` also covers a literal default of a secret Shape, and `WASMS-L009` a default that reads `$vars`. `WASMS-L209` (scan-ready) reports an Interaction of a protocol whose requests are rendered that has no Observation that got through (`allowed`, `redirected` or `partial`) and a required parameter without a default.

## Consequences

- An Interaction from documentation can describe a request on its own. A scanner can start from it and record the first Observation.
- A request from defaults is not known to work. A caller must read `source.basis` before it treats a response as a baseline.
- Insertion points are the same for both bases: a slot from a default is insertable under the same rules as any other parameter slot.
- `render_request` of `wasms mcp` and `wasms materialize` use defaults when the Interaction has no Observation, and say so.
- Importers do not write defaults. An importer records Observations, which are better.
- Existing models are unchanged. No existing template changes except for the new member `source.basis`.

## Alternatives considered

- **One Observation marked canonical.** It needs a State and a disposition, so it would be an Observation that nobody observed. Evidence and intention would mix.
- **`examples` on the Shape.** A Shape is shared between parameters, and an example is a valid value, not necessarily one that makes this request work (an order id that exists, a product that is in stock).
- **Defaults also when an Observation leaves a parameter out.** The request of an Observation would then differ from what was sent.
- **All eight value sources.** `fuzz` and `external` give no value, and `variable` has no Observation to look in.
