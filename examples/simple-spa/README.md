# Acme Store example

`application.json` models a fictional browser storefront backed by a REST API.

It demonstrates:

- Anonymous, customer, and administrator States
- Concrete Principals and same-role ownership for IDOR testing
- Public, authenticated, ownership-sensitive, and administrative Interactions
- Path, query, header, and JSON-body Inputs
- Data Model bindings and Value Sets
- Observation Variables with external and role-relative providers
- Allowed and denied dispositions

`derived-requests.http` shows representative raw HTTP generated from the model. Placeholder values remain visible when a tester, secret store, or Workflow must supply them.

The example is bundled into `apps/explorer`; it is not a live target application and the `.example` hostname is intentionally non-routable.
