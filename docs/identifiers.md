# Identifiers and references

## Identifier format

WASMS identifiers are human-readable and hierarchical:

```
segment(:segment)+
```

Rules:

- At least two segments separated by `:`
- Each segment: starts with alphanumeric; then alphanumerics, `.`, `_`, or `-`
- Case-sensitive; prefer lowercase kebab-case segments

Schema: `schemas/meta/identifier.json`

## Recommended patterns

| Kind | Pattern | Example |
| --- | --- | --- |
| Application | `org:app` | `acme:shop` |
| Target Scope | `org:app:target:name` | `acme:shop:target:production` |
| Interface | `org:app:iface:name` | `acme:shop:iface:rest-api` |
| State | `org:app:state:name` | `acme:shop:state:admin` |
| Role | `org:app:role:name` | `acme:shop:role:admin` |
| Principal | `org:app:principal:name` | `acme:shop:principal:customer-a` |
| Workflow | `org:app:workflow:name` | `acme:shop:workflow:login` |
| Interaction | `org:app:iface:name:interaction` | `acme:shop:iface:rest-api:create-order` |
| Observation | `…:interaction:obs:name` | `acme:shop:iface:rest-api:create-order:obs:default` |
| Entity | `org:app:data:Entity` | `acme:shop:data:Order` |
| Field | `org:app:data:Entity.field` | `acme:shop:data:Order.id` |
| Value Set | `org:app:values:name` | `acme:shop:values:order-status` |
| Finding | `org:app:…:finding:name` | `acme:shop:iface:rest-api:finding:cors` |
| Technology | `library:technology:name` | `library:technology:nginx` |

States are commonly shared across Interfaces, so their ids are Application-scoped (`org:app:state:name`) rather than Interface-scoped.

Field ids use a dot inside the final segment (`Entity.field`) so the field remains addressable as a single identifier string. The owning Entity id is the field id with the final `.field` removed (`acme:shop:data:Order.id` → `acme:shop:data:Order`). A linter uses this to resolve every `fieldRef` to its Entity — see [validation.md](validation.md).

## Object references

Cross-document links use a Reference object:

```json
{
  "id": "library:technology:nginx",
  "uri": "../../../libraries/technologies/nginx.json",
  "description": "Edge reverse proxy"
}
```

- `id` is required and is the stable identity.
- `uri` is optional local resolution until a registry exists (relative to the referring file).
- Do not embed Technology (or other shared library) objects inside Applications.

Schema: `schemas/meta/reference.json`

## Refs only (no embedded objects)

Graph collections are References, not nested object bodies:

- `targetScopeRefs`, `interfaceRefs`, `interactionRefs`
- `stateRefs`, `roleRefs`, `principalRefs`
- `workflowRefs`, `valueSetRefs`, `findingRefs`
- `dataModelRef`, `formRef`, `entityRefs`
- `technologies` (already Reference arrays)

Parents never embed Target Scopes, Interfaces, States, Roles, Principals, Workflows, Forms, Entities, Value Sets, or Findings. Each of those is its own document with a stable `id`.

Exceptions that remain nested because they are owned and not shared:

- Interaction `representation` and `observations`
- Entity `fields`
- Observation Inputs / Outputs / Outcomes / Variables
- Workflow `steps`

Bare identifier fields (not Reference objects) are used for single required links such as Interface `targetScopeRef` and Observation `stateRef`.
