# Acme Store example

A multi-file WASMS graph for a fictional browser storefront backed by a REST API.

## Layout

```
application.json          # graph root (refs only)
targets/
roles/
principals/
states/
value-sets/
data-model/
  data-model.json
  entities/
forms/
interfaces/
interactions/
derived-requests.http
```

Every Application / Interface / Data Model collection uses References. Observations stay nested inside their Interaction because they are not shared.

## What it demonstrates

- Anonymous, customer, and administrator States
- Concrete Principals and same-role ownership for IDOR testing
- Public, authenticated, ownership-sensitive, and administrative Interactions
- Path, query, header, and JSON-body Inputs
- Data Model bindings and Value Sets
- Observation Variables with external and role-relative providers
- Allowed and denied dispositions

`derived-requests.http` shows representative raw HTTP generated from the model. Placeholder values remain visible when a tester, secret store, or Workflow must supply them.

The example is bundled into `apps/explorer`. It is not a live target application; the `.example` hostname is intentionally non-routable.
