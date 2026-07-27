# WASMS Explorer

Static React application for navigating a modeled Application and deriving raw HTTP requests from REST Interactions.

## Features

- Interactive Application graph
- Raw object inspection
- REST request composer
- State, Observation, and parameter selection
- Structured unresolved-value diagnostics
- Editable and copyable raw HTTP
- Guided WASMS tutorial
- Local loading of a multi-file Application graph (select all JSON files)

The app generates requests but never sends them.

## Development

From the repository root, install dependencies:
```
npm install
```

Start the development server:
```
npm run dev
```

Build the static site:
```
npm run build
```

The production output is written to `apps/explorer/dist`. Vite uses a relative asset base, so the output can be hosted under a GitHub Pages project path.

## Current loading boundary

The bundled Acme Store example is resolved from many JSON documents under `examples/simple-spa`. The file picker accepts multiple JSON files from a refs-only graph (one Application plus the documents it references). Folder-drop / zip import is future work.
