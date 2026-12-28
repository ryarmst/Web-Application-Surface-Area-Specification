# @wasms/mcp

An MCP server that lets a language model answer questions about WASMS models, from milestone M6, phase L1 ([notes/m6-plan.md](../../notes/m6-plan.md)). It is read-only: it changes no model and sends no requests to the applications.

Requires Node.js 22.13 or later. Build first with `npm run build`.

## Running it

`wasms mcp` speaks the Model Context Protocol over standard input and output, so an MCP client starts it. For Claude Code, run this in the repository:

```bash
claude mcp add wasms -- node "$PWD/packages/cli/dist/cli.js" mcp --store "$PWD/.wasms/store"
```

Without Node on the host, let the client start a container. The paths after `mcp` are inside it:

```bash
claude mcp add wasms -- docker run --rm -i -u "$(id -u):$(id -g)" -v "$PWD:/w" -w /w node:22-slim node packages/cli/dist/cli.js mcp examples/simple-spa
```

Other clients take the same command and arguments in their configuration.

| Argument | Serves |
| --- | --- |
| `<folder>...` | Application folders (each holds an `application.json`), named after the folder |
| `--store <dir>` | A store. With no folder given, the default is `$WASMS_STORE`, then `.wasms/store`. |
| `--app <slug>` | Only this application of the store (repeatable) |

Changes made elsewhere, such as in `wasms serve`, show in the next answer. Changesets waiting for review are counted by `overview` but not included.

## Tools

| Tool | Answers |
| --- | --- |
| `list_apps` | Which applications there are |
| `overview` | What an application is made of, and how much is tested and verified |
| `find` | Which objects match some words, a type, a method, a tag, or a path. A real path or URL such as `/orders/42` finds the Interaction that serves it; a URL matches only its own host. |
| `get` | Whole objects as JSON, or a part by JSON Pointer |
| `matrix` | What each State got from each Interaction, and what was never tested. For one Interaction also its description, each Observation's notes, parameters with no recorded value, the Controls in front of it and the Technologies it runs on. With an `engagement`, pairs it leaves out are marked out of scope. |
| `data_flow` | Where a Shape or Entity is sent, returned and changed, including inside other Shapes and as a session value |
| `render_request` | A sample request for an Interaction as a State, raw or as curl, with what to fill in, where each value comes from, and how the State signs in. Covers `rest`, `document`, `graphql` and `soap`. |
| `get_evidence` | A recorded request and response |
| `check` | Lint and analysis results, including evidence that contradicts the model, most serious first and counted by rule. `rule` keeps one rule. Above 1,000 exchanges it says so and compares evidence only when asked about one Interaction. |
| `describe_type` | The JSON Schema with the members it inherits, registered terms and an example for a type |

Objects can be named by id, slug or exact name. When a name fits several, the answer lists them. `app` can be left out when there is only one application, or when an object is named by its id. Answers are plain text of at most 40,000 characters, evidence included; lists are paged with `limit` and `offset`.

When `render_request` is not told which Observation to use, it takes one that was allowed. If the State was never tried on the Interaction, it borrows another State's values and says so. It also points out what would make the request fail or mislead:

- a value given by the caller that does not fit the parameter's Shape, such as `5` where the Shape is base64;
- a recorded value that is probably good only once, such as an `Idempotency-Key`;
- a session the request does not carry, because the model knows the Auth Scheme and not how the State sends it. `wasms import har` leaves models in this state.

## What the model sees

- **Secrets** are `$secrets` handles. The server does not have their values.
- **Evidence** is returned as stored ([ADR 0022](../../docs/decisions/0022-evidence-redaction-optional.md)), which can include live cookies and tokens. A client that uses a hosted model sends them to that model's provider.
- **Text from the application** can contain instructions aimed at the model. Exchanges are returned between randomly named markers, names are flattened to one line in lists, and the server's instructions say to treat all of it as data. This lowers the risk and does not remove it.

## From code

`createServer(source)` returns the server for a `ModelSource`: `storeSource(store, slugs?)`, `folderSource(dirs)` or `combineSources([...])`. `serve(source)` runs it over standard input and output.

## Tests

`src/server.test.ts` runs the tools through a real MCP client. Its "questions a person asks" are the fixed question set of phase L1: each lists the calls that answer it and the facts the answers must contain. `packages/cli/src/mcp.test.ts` starts the built command as a client does.
