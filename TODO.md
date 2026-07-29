# TODO

Future work for WASMS. Not scheduled; listed to guide design continuity.

## Tooling

- [ ] CLI: `wasms validate` for a multi-file application graph
- [ ] CLI: `wasms lint` for unresolved refs, Shape rules, and path parameters
- [ ] CLI: `wasms scaffold` for application / interface / interaction templates
- [ ] Editor JSON Schema association / catalog for autocomplete
- [ ] Resolver that follows Reference `id` + optional `uri`

## Protocol representations

- [ ] Expand GraphQL representation (document, variables, selection sets as observed)
- [ ] Expand WebSocket message model (types, routing keys, correlation)
- [ ] SOAP representation
- [ ] Salesforce Aura representation
- [ ] Generic RPC representation guidelines
- [ ] Browser/document representation for navigation and form posts

## Core model

- [x] First-class **Workflow** objects (Arazzo-inspired steps over Interaction ids) — added in 0.3.0
- [x] First-class **Role** / **Principal** objects with ownership — added in 0.3.0
- [ ] Explicit **Relationship** objects with confidence/conditions metadata
- [ ] Evidence store backing Observation `examples` refs (captured request/response and message exchanges)
- [ ] Stronger data-flow edges derived from shared `shapeRef` values
- [ ] Authorization-matrix report derived from State `roleRefs` + Observation `disposition`
- [ ] Package/profile metadata on Application (owners, classification)

## Libraries and registry

- [ ] Seed Technology library documents
- [ ] Shared Finding name/state vocabularies (CORS, CSRF, cache, …)
- [ ] Object registry / knowledge graph storage
- [ ] Global resolution of `library:*` identifiers

## Automation

- [ ] Workflow executor: resolve runtime expressions, run steps, evaluate criteria and branching
- [ ] Secure credential storage / resolution for `Principal.credential.secretRef`
- [x] Proof-of-concept REST Interaction → raw HTTP transformer
- [ ] Production transformer: Shape-aware serialization, expression evaluation, and multi-file graph resolution
- [ ] Parameter generation from Shapes and `${variable}` providers
- [ ] Session handling for authenticated sequences via Workflows that `producesStates`
- [ ] Security scan drivers consuming Findings + Interactions + `standardFlow` labels
- [ ] Import helpers inspired by OpenAPI (one-way, lossy, explicit)

## Documentation and examples

- [x] End-to-end fictional SPA Application under `examples/simple-spa`
- [x] Static graph explorer, request composer, and guided tutorial
- [x] Browser loader for multi-file graphs by object id (explorer); URI-based folder resolution still open
- [ ] Mapping cookbook (auth code flows, file upload, SSE, …)
- [ ] Versioning and compatibility policy for 0.5.0 and later
