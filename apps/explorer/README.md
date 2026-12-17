# WASMS Explorer

A static React app for browsing a WASMS 0.6 model. It reads models; editing is milestone M7.

## Views

- **Application graph**: Target Scopes, Controls, Interfaces, Interactions and States, with the raw document, active Controls and Findings for the selection.
- **Authorization matrix**: Interactions against States, with observed dispositions, untested applicable cells and not-applicable cells. Click a cell to compose that request.
- **Request composer**: builds raw HTTP for `rest` and `document` Interactions from a chosen Observation and State, using `@wasms/rest-transformer`. Values for `$session`, `$secrets` and other expressions can be typed in for the page; they are not stored.
- **Lint**: findings from `@wasms/core` at every level.
- **Guided tutorial**.

The four bundled examples are selectable from the header. **Load graph JSON files** loads a local model: select every JSON file of an export folder (evidence files are skipped).

The app never sends requests, resolves secrets or runs Workflows.

## Development

From the repository root:

```bash
npm install
```

```bash
npm run dev
```

```bash
npm run build
```

The production build goes to `apps/explorer/dist` with a relative asset base, so it can be hosted under a GitHub Pages project path.
