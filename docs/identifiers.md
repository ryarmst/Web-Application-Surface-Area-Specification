# Identifiers and references

## Identifier format

WASMS identifiers contain at least two colon-separated segments:

```text
segment(:segment)+
```

Each segment starts with an alphanumeric character and may also contain `.`, `_`, or `-`. Identifiers are case-sensitive. Prefer lowercase kebab-case.

## Recommended patterns

| Object type | Pattern |
| --- | --- |
| Application | `org:app` |
| Target Scope | `org:app:target:name` |
| Interface | `org:app:iface:name` |
| Interaction | `org:app:iface:name:interaction` |
| Observation | `…:interaction:obs:name` |
| Shape | `org:app:shape:name` |
| Entity | `org:app:data:Entity` |
| State | `org:app:state:name` |
| Role | `org:app:role:name` |
| Principal | `org:app:principal:name` |
| Workflow | `org:app:workflow:name` |
| Finding | `org:app:…:finding:name` |
| Technology | `library:technology:name` |

## Reference objects

Application and other graph collections use Reference objects:

```json
{
  "id": "acme:shop:shape:user-id",
  "uri": "shapes/user-id.json",
  "description": "User identifier Shape."
}
```

`id` is stable identity. `uri` is an optional local path relative to the referring file.

Reference collections include:

- `targetScopeRefs`, `interfaceRefs`, and `interactionRefs`
- `shapeRefs` and `entityRefs`
- `stateRefs`, `roleRefs`, and `principalRefs`
- `workflowRefs` and `findingRefs`
- `technologies`

Single links often use a bare identifier, such as `targetScopeRef`, `stateRef`, `shapeRef`, or `entityRef`.

## Nested objects

Objects that are owned by one parent stay nested:

- Interaction representation and Observations
- Observation Inputs, Outputs, Outcomes, and Variables
- Entity `{ name, shapeRef }` entries
- Workflow Steps
- inline Shapes
