# WASMS: notes for agents

Read [notes/README.md](notes/README.md) first. It shows the current state, the active work (add a row before you start), and the conventions for working alongside other sessions. Open work is in [TODO.md](TODO.md); the milestone plan is in [notes/plan-0.6.md](notes/plan-0.6.md).

- The spec lives in `schemas/`, `registry/` and `docs/`. After changing schemas or registries, run `npm run generate` and commit the generated files (CI runs `generate:check`).
- Checks: `npm run generate:check && npm run build && npm test && npm run validate && npm run lint`; for changes to a `package.json` or its dependencies, also `npm run check:packages`; for explorer changes, also `npm run e2e` in `apps/explorer` after `npx vite build`.
- Node 22 or later. If Node is not installed on the host, run the commands in a `node:22-slim` container with the repository mounted. Run Playwright in `mcr.microsoft.com/playwright:v1.57.0-noble`, the image CI uses.
- Do not commit or push unless Ryan asks. Pushing `main` redeploys GitHub Pages.
- Keep `gemini/` out of git; it holds reviews by another model.
- Captured evidence is stored as captured. Do not add redaction unless asked ([ADR 0022](docs/decisions/0022-evidence-redaction-optional.md)).
