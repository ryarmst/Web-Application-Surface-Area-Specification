# State

A State is a complete set of conditions under which an Interaction runs. It may name Roles, a Principal, ambient request Inputs, and free-form attributes.

States are never inherited or merged. If a request needs different credentials, headers, or conditions, use a different State.

```json
{
  "id": "acme:shop:state:authenticated",
  "name": "authenticated-user",
  "description": "Logged-in customer session.",
  "roleRefs": ["acme:shop:role:customer"],
  "principalRef": "acme:shop:principal:customer-a",
  "request": {
    "inputs": [
      {
        "name": "Authorization",
        "description": "Bearer credential supplied by the runtime.",
        "location": "header",
        "shapeRef": "acme:shop:shape:authorization-header",
        "from": "$principal.credential.secretRef"
      }
    ]
  }
}
```

Ambient State Inputs have a direct `shapeRef` because they do not link to an Interaction parameter.

## Related concepts

- **State**: who acts and which ambient conditions apply.
- **Observation `when`**: input conditions that distinguish sibling Observations.
- **Precondition**: what must be true before attempting an Interaction.
- **Disposition**: the observed result of an attempt.

An Observation names exactly one State. An Interface lists the States available to its Interactions.
