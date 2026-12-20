# @wasms/import

The HAR and Burp Suite importers from milestone M5, phase S4 ([notes/m5-plan.md](../../notes/m5-plan.md)). An importer reads captured traffic and turns it into Target Scopes, Interfaces, Interactions, States and Observations, with every request kept as evidence. The result is one changeset with source `import`, applied to a store or held for review, or written to an application folder when there is no store.

Requires Node.js 22.13 or later.

## From the command line

`--app` names the application in the store. The store is `--store <dir>`, then `$WASMS_STORE`, then `.wasms/store`, as for `wasms store`.

```bash
npx wasms import har capture.har --app shop            # creates "shop" on first import
npx wasms import burp history.xml --app shop --pending  # queue the changeset for review
npx wasms store accept chg_01MA…                        # then apply it
npx wasms import har capture.har --out models/shop      # write an application folder instead of a store
```

| Option | Effect |
| --- | --- |
| `--pending` | Queue the changeset instead of applying it (store only). |
| `--keep-static` | Also import images, fonts, stylesheets, scripts and media, which are skipped by default. |
| `--name <name>` | Application name when the import creates the application (default: the host). |
| `--actor <name>`, `--message <text>` | Recorded on the changeset. The default actor is the user name. |

The command prints what it read and changed, including how many requests went to each State.

## What an import produces

**Exchanges.** Each request becomes an Exchange through core's `toExchange`, stored as captured ([ADR 0022](../../docs/decisions/0022-evidence-redaction-optional.md)): cookies and tokens are kept. Identical request and response pairs share one exchange. Static assets are recognised by response content type (`isStaticContentType`) or file extension and are not imported at all unless `--keep-static` is given.

**Target Scopes and Interfaces.** Requests are grouped by origin and base path. A first path segment such as `api`, `rest`, `graphql` or `v2` (and `api/v1`) starts a base path, and requests under it go to a `rest` Interface on a Target Scope for that base URL. Outside a base path, `GET` and `POST` requests that are not JSON or XML go to a `document` Interface (pages), and the rest to a `rest` Interface. An existing Target Scope whose `baseUrl` covers a request is used instead of a new one.

**Interactions.** A request belongs to an existing Interaction when that Interaction's path template matches the request path and their signatures agree ([ADR 0008](../../docs/decisions/0008-interaction-signatures.md)); when several templates match, the one with the most literal text wins. Otherwise a new Interaction is made with `inferPathTemplate`, so `/api/orders/ord_7c1f00a1` becomes `/orders/{orderId}` on the `/api` Interface. Parameters come from the path, the query string, headers that browsers do not add on their own, and top-level JSON, form and multipart body members, each with an inline Shape ([ADR 0013](../../docs/decisions/0013-shapes.md)). A later request can add parameters (a query parameter seen only on the second page, say). Shapes are taken only from requests the server accepted, so a value that drew a 400 does not widen a parameter's Shape. New Interactions are `reviewStatus: unreviewed`, with `safety` guessed from the method.

**Auth Schemes.** The model's Auth Schemes with `sessionIdentifiers` are used when it has any. Otherwise the importer infers them from the traffic, with lower confidence, for a person to review:

- a `session-cookie` scheme for cookies that a response sets and later requests send back, if they are HttpOnly or named like a session (`sid`, `session`, `auth`, `token`). `rotation` is `per-response` when a response replaces the value mid-session, otherwise `on-login`;
- `companionTokens` for CSRF cookies whose value a request echoes in a header (`XSRF-TOKEN` in `X-XSRF-TOKEN`);
- `bearer-token` and `basic` schemes for those `Authorization` headers;
- `unauthenticatedSignature: $statusCode == 401` when any response is a 401.

**States.** Requests are taken in time order and attributed through the session values they carry, which are hashed (sha256) and never written to documents:

- a request with no session value is **Anonymous**;
- a successful sign-in (a body with a user field such as `email` or `username` and a password field, or HTTP Basic) makes the session values its response issues belong to that user, who gets a Principal and a State named after them;
- a value a response issues on any other request (session rotation) belongs to whoever sent that request;
- a value that matches nothing goes to an **Unattributed** State, for a person to sort out.

The hashes attributed to a State are kept on it, under `extensions["x-wasms-import"].sessionHashes`, so a later capture without the sign-in (a Burp history of the same session, say) is still attributed.

**Observations.** Requests are grouped by Interaction, State, disposition and status, and each group is one Observation, with `origin: observed` and `verified: false`. It holds Inputs read from the first request (values of parameters named like passwords, secrets, tokens or signatures are left out), a `response` block with the status, content type, an inline body Shape merged over every JSON response of that Interaction and status, the redirect location, and a proposed signature, and evidence links to the first and latest exchange. The disposition comes from the Interface's default signatures and its Auth Schemes' unauthenticated signature (core's `classifyExchange`), then from the status code. A redirect to a login page counts as `unauthenticated`.

**Re-import.** Importing traffic again matches existing Interactions and Observations instead of creating new ones. An Observation whose latest linked exchange is already the newest in the new traffic is left alone, so importing the same file twice changes nothing; otherwise the newest exchange becomes its `latest` evidence.

## From code

```ts
import { readFile } from "node:fs/promises";
import { importIntoStore, parseHar, planImport } from "@wasms/import";
import { SqliteStore } from "@wasms/store";

const store = await SqliteStore.open(".wasms/store", { create: true });
const entries = parseHar(await readFile("capture.har", "utf8"));
const { report, changeset } = await importIntoStore(store, "shop", entries, { format: "har", actor: "alice" });
```

`planImport(documents, entries, options)` does the work without touching a store or the disk. It returns the documents to write (new and changed, in full), the exchanges to store and a report, so other callers (the MCP server, the Burp extension) can apply the plan their own way. `importIntoFolder` applies it to an application folder. `parseBurpXml` reads a Burp XML export (base64 or plain items, chunked and gzip, deflate or br bodies) into HAR entries.

## Limits

- The importer recognises REST and page traffic only. GraphQL, SOAP and JSON-RPC requests become `rest` Interactions without a discriminator, and WebSocket messages are not read (HAR 1.2 has no place for them).
- A disposition from a status code cannot tell an authorization denial from a missing record: a 404 for another user's object is recorded as `not-found`. Correct it, or add `defaultSignatures` to the Interface before importing.
- No Roles, Workflows or Entities are created. A sign-in is recognised but not turned into a login Workflow, so States with a Principal are reported by `WASMS-L203` at the `scan-ready` level.
- Interactions get no description, so each new one is reported by `WASMS-L101` at the `mapped` level until a person describes it.

## Tests

`test/fixtures/` holds real traffic from the `shopfront` test application (`~/projects/wasms-targets`): `shopfront-session.har` (an anonymous visitor, then Alice and Bob signed in, 66 requests), `shopfront-revisit.har` (a later, overlapping capture) and `shopfront-burp.xml` (six of Bob's requests as a Burp export). `test/record-shopfront.mjs` recorded them; run it against a freshly restarted shopfront to record them again.
