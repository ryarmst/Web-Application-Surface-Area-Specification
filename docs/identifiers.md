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
- `uri` is optional local resolution until a registry exists.
- Do not embed Technology (or other shared library) objects inside Applications.

Schema: `schemas/meta/reference.json`

## Inline vs referenced

Most collections accept either inline objects or `*Refs`:

- `targetScopes` / `targetScopeRefs`
- `interfaces` / `interfaceRefs`
- `interactions` / `interactionRefs`
- `states` / `stateRefs`
- `roles` / `roleRefs`
- `principals` / `principalRefs`
- `workflows` / `workflowRefs`
- `dataModel` / `dataModelRef`

Prefer references for anything shared or large — States especially, since the same principal is typically reused across Interfaces. Inline is acceptable for small, single-app-only objects while authoring.

The Interface `targetScopeRef` is a single identifier, not a collection: an Interface is bound to exactly one Application Target Scope.
