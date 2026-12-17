# WASMS Explorer

A static React web application for browsing WASMS 0.6 models, checking authorization coverage, inspecting lint findings, and composing raw HTTP requests.

**Live:** <https://ryarmst.github.io/Web-Application-Surface-Area-Specification/>, deployed from `main` by `.github/workflows/pages.yml` with the four example models built in.

> **Read-only today:** The Explorer lets you traverse and inspect models and derive requests safely without sending traffic or resolving secrets. Interactive editing is planned for milestone **M7** ([TODO.md](../../TODO.md)).

## What You Can Do

- **Application Graph:** Visualize Target Scopes, Controls, Interfaces, Interactions, and States; click any node to inspect its raw JSON, active Controls, and linked Findings.
- **Authorization Matrix:** View every Interaction against every State (`allowed`, `denied`, `UNTESTED`, or `-` for non-applicable States) and jump straight to the request composer.
- **Request Composer:** Build copyable raw HTTP/1.1 requests for `rest` and `document` Interactions using `@wasms/rest-transformer`. Type temporary test values for `$session` or `$secrets` expressions in-page (never saved or sent).
- **Lint Panel:** Inspect `error`, `mapped`, and `scan-ready` findings from `@wasms/core` in real time.
- **Guided Tutorial:** Interactive 6-step walkthrough of how WASMS objects connect.

Switch between all four bundled examples (`simple-spa`, `graphql-api`, `soap-service`, `oauth-flow`) from the top bar, or click **Load graph JSON files** to open a local 0.6 export folder (select all JSON files; evidence files are skipped automatically).

## Running Locally

From the repository root:

```bash
npm install
npm run dev      # builds @wasms/core & @wasms/rest-transformer, then starts Vite
npm run build    # outputs static site to apps/explorer/dist
```

The production build uses a relative asset base (`base: "./"`), so `apps/explorer/dist` can be hosted directly under a GitHub Pages subpath. The Pages workflow runs on pushes to `main` that change the explorer, the packages, the examples, the schemas or the registry, and can be started by hand from the Actions tab.
