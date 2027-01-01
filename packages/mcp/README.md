# @wasms/mcp

An MCP server that lets a language model answer questions about WASMS models and change models in a store, from milestone M6, phases L1 to L3 ([notes/m6-plan.md](../../notes/m6-plan.md)). It sends no requests to the applications.

Requires Node.js 22.13 or later. Build first with `npm run build`.

To set up an agent that maps a running application with this server and wasms-constructor, see [Map an application with an agent](../../docs/agent-mapping.md).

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

| Option | Effect |
| --- | --- |
| `--read-only` | Leaves out the tools that change models |
| `--captures <folder>` | Adds `ingest_capture`, which imports HAR and Burp XML files from this folder (needs a store) |
| `--review all` | Every change waits for review, not only those the review rule holds |

Applications served from folders are always read-only. To change one, copy it into a store with `wasms store import`.

Changes made elsewhere, such as in `wasms serve`, show in the next answer. Changesets waiting for review are counted by `overview` but not included.

## Tools

| Tool | Answers |
| --- | --- |
| `list_apps` | Which applications there are |
| `overview` | What an application is made of, and how much is tested and verified |
| `find` | Which objects match some words, a type, a method, a tag, a path, or a review state. A real path or URL such as `/orders/42` finds the Interaction that serves it; a URL matches only its own host. |
| `get` | Whole objects as JSON, or a part by JSON Pointer |
| `matrix` | What each State got from each Interaction, and what was never tested. For one Interaction also its description, each Observation's notes, parameters with no recorded value, the Controls in front of it and the Technologies it runs on. With an `engagement`, pairs it leaves out are marked out of scope. |
| `data_flow` | Where a Shape or Entity is sent, returned and changed, including inside other Shapes and as a session value |
| `render_request` | A sample request for an Interaction as a State, raw or as curl, with what to fill in, where each value comes from, and how the State signs in. Covers `rest`, `document`, `graphql` and `soap`. |
| `get_evidence` | A recorded request and response |
| `list_exchanges` | Every stored exchange with its full hash, result, State, Interaction and the values it sent, by any of these or by a text in it |
| `check` | Lint and analysis results, evidence that contradicts the model, and captured requests that the model does not explain, most serious first and counted by rule. `rule` keeps one rule. Above 1,000 exchanges it says so and compares evidence only when asked about one Interaction. |
| `describe_type` | The JSON Schema with the members it inherits, registered terms and an example for a type. When changes are allowed, also a change that creates one. |
| `propose_changes` | Creates, edits or deletes objects (see [Changing a model](#changing-a-model)) |
| `ingest_capture` | Imports a capture and says what is unclear (see [Mapping traffic](#mapping-traffic)) |
| `map_traffic` | Decides what captured requests mean, applies that to all of them, and checks the result |

Objects can be named by id, slug or exact name. When a name fits several, the answer lists them. `app` can be left out when there is only one application, or when an object is named by its id. Answers are plain text of at most 40,000 characters, evidence included; lists are paged with `limit` and `offset`.

When `render_request` is not told which Observation to use, it takes one that was allowed. If the State was never tried on the Interaction, it borrows another State's values and says so. It also points out what would make the request fail or mislead:

- a value given by the caller that does not fit the parameter's Shape, such as `5` where the Shape is base64;
- a recorded value that is probably good only once, such as an `Idempotency-Key`;
- a session the request does not carry, because the model knows the Auth Scheme and not how the State sends it. `wasms import har` leaves models in this state.

## Changing a model

`propose_changes` takes a message and a list of changes, and writes all of them as one changeset or none:

```json
{
  "message": "Add the order export and what a customer gets from it",
  "changes": [
    {
      "action": "create",
      "type": "interaction",
      "id": "new:export",
      "document": {
        "interfaceRef": "ifc_01M8QEDC040000000000000004",
        "name": "Export orders",
        "protocol": "rest",
        "representation": { "method": "GET", "path": "/orders/export" }
      }
    },
    {
      "action": "create",
      "type": "observation",
      "in": "new:export",
      "document": { "stateRef": "st_01M8QEDC0C000000000000000C", "disposition": "denied", "response": { "status": 403 } }
    },
    { "action": "edit", "id": "Get order", "set": [{ "path": "/tags/-", "value": "orders" }] }
  ]
}
```

- **`create`** leaves out `id`, `$schema`, `applicationRef` and `provenance`; the server fills them in. Provenance becomes origin `inferred`, `verified: false`, confidence 0.5 and source `llm`, except for members the change gives. `new:…` names an object that other changes in the call refer to, in any order.
- **`edit`** sets and removes values by JSON Pointer and leaves the rest as it is. An Observation is edited by its own id. A rule that an edit adds to `intendedAccess` gets the same provenance of its own, unless it gives one, such as origin `documented` with the document as `source`.
- **`delete`** removes a document or an Observation.
- **`dryRun`** checks and reports without writing.

**Checks.** The result must match the schemas, and may not add an error-level lint result such as a reference to nothing or a duplicate Interaction. Otherwise nothing is written and the answer lists every problem with the change it comes from. New warnings, such as a missing description, are listed after the write.

**Review.** The store decides what waits for a person ([ADR 0030](../../docs/decisions/0030-review-rule.md)). New facts, and changes to unverified facts that no person wrote, apply at once. Changes to facts that are verified or that a person wrote wait in the explorer's **Changes** view, and the model is unchanged until someone accepts them. Changing an Interaction's request, such as its method or path, waits when one of its Observations is such a fact. A call that mixes the two is refused with both lists. The model then sends them apart, or sends everything with `review: true` when they depend on each other.

A changed fact stops being verified, and a model cannot verify one: a person does that in the explorer. The history names the client as the author. If another program changes a document between reading and writing, the edit is applied again to the new version.

In the example above, "Get order" is verified in the Acme Store example, so the call is refused until the edit is sent on its own.

## Mapping traffic

1. **`ingest_capture`** imports a file from the `--captures` folder, and creates the application when there is none of that name. It answers with the Interactions it drafted, samples for `get_evidence`, open points such as a session that belongs to no State or a header that looks like an API key, and the [mapping checks](../../docs/lint-rules.md#mapping-checks-wasms-m002--wasms-m007).
2. **`map_traffic`** settles the open points. Each decision applies to every stored exchange and to later imports. Without decisions it checks again, and `dryRun` writes nothing.

| Decision | Example |
| --- | --- |
| `operation` | `{ "kind": "operation", "path": "/rpc", "in": "body", "name": "/action" }` |
| `template` | `{ "kind": "template", "path": "/b/{slug}", "except": ["new"] }` |
| `session` | `{ "kind": "session", "carriedBy": { "in": "cookie", "name": "sid" } }`, then `{ "kind": "session", "session": "5afb80c1", "state": "Bob" }` |
| `disposition` | `{ "kind": "disposition", "on": "Get order", "when": [{ "context": "$response.body", "type": "jsonpath", "condition": "$.error == 'Not yours'" }], "means": "denied" }` |
| `skip` | `{ "kind": "skip", "path": "/telemetry/*", "reason": "Telemetry" }` |
| `no-fit` | `{ "kind": "no-fit", "path": "/live", "closest": "rest", "reason": "The operation is inside a binary frame" }` (`closest` is a protocol name, or a custom one such as `x-grpc`) |

Paths are whole paths as in the request, or URLs when several hosts have the path. Any decision can have a `question` for a person. It is stored on the facts concerned, and `find` with `review: "question"` lists them.

A decision that changes a fact that is verified, or that a person wrote or accepted, waits in **Changes**. The others in the call are applied. When a decision cannot be applied at all, nothing in the call is written and the answer says why.

The decisions are kept in the model ([ADR 0031](../../docs/decisions/0031-mapping-decisions.md)). What a model maps is not verified by the exchanges it was mapped from.

Only files directly in the folder can be read: no paths and no links.

## What the model sees

- **Secrets** are `$secrets` handles. The server does not have their values.
- **Evidence** is returned as stored ([ADR 0022](../../docs/decisions/0022-evidence-redaction-optional.md)), which can include live cookies and tokens. A client that uses a hosted model sends them to that model's provider.
- **Text from the application** can contain instructions aimed at the model. Exchanges are returned between randomly named markers, names are flattened to one line in lists, and the server's instructions say to treat all of it as data. This lowers the risk and does not remove it. The review rule limits what a misled model can change without a person seeing it, but it can still add unverified facts, and change or delete unverified ones. Every changeset can be reverted.

## From code

`createServer(source)` returns the server for a `ModelSource`: `storeSource(store, slugs?, { write?, reviewAll?, captures? })` (read-only unless `write` is true), `folderSource(dirs)` or `combineSources([...])`. `serve(source)` runs it over standard input and output.

## Tests

`src/server.test.ts` runs the tools through a real MCP client. Its "questions a person asks" are the fixed question set of phase L1: each lists the calls that answer it and the facts the answers must contain. `src/mapping.test.ts` covers captures and mapping. `src/propose.test.ts` covers changes, and creates one object of every type from the examples `describe_type` shows. `packages/cli/src/mcp.test.ts` starts the built command as a client does.
