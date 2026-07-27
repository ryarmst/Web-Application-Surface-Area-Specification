# Examples

Examples are multi-file Application graphs and derived artifacts used by documentation, tests, and the visual explorer.

- [`simple-spa`](simple-spa) models the fictional Acme Store SPA as independent documents linked by References, plus representative raw HTTP derived from its REST Interactions.

Object bodies are never embedded in parent documents. Parents hold Reference objects (`{ id, uri? }`); tools resolve them by id (and optional local `uri`).
