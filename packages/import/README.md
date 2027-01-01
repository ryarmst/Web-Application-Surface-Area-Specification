# @wasms/import

The HAR and Burp Suite importers from milestone M5, phase S4, and the OpenAPI importer and exporter from phase S5 ([notes/m5-plan.md](../../notes/m5-plan.md)). An importer reads captured traffic and turns it into Target Scopes, Interfaces, Interactions, States and Observations, with every request kept as evidence. The result is one changeset with source `import`, applied to a store or held for review, or written to an application folder when there is no store.

Requires Node.js 22.13 or later.

## From the command line

`--app` names the application in the store. The store is `--store <dir>`, then `$WASMS_STORE`, then `.wasms/store`, as for `wasms store`.

```bash
npx wasms import har capture.har --app shop            # creates "shop" on first import
npx wasms import har alice.har bob.har --app shop      # the recordings of several States as one changeset
npx wasms import burp history.xml --app shop --pending  # queue the changeset for review
npx wasms store accept chg_01MA…                        # then apply it
npx wasms import har capture.har --out models/shop      # write an application folder instead of a store
```

| Option | Effect |
| --- | --- |
| `--pending` | Queue the changeset instead of applying it (store only). |
| `--keep-static` | Also import images, fonts, stylesheets, scripts and media, which are skipped by default. |
| `--keep-not-found` | Also make Interactions of requests that got only 404 or 410 (see [below](#requests-that-found-nothing)). |
| `--state <name>` | The State that sent every request in the files. |
| `--name <name>` | Application name when the import creates the application (default: the `--app` slug, or for `--out` the folder name; the description records the host). |
| `--actor <name>`, `--message <text>` | Recorded on the changeset. The default actor is the user name. |

The command prints what it read and changed, including how many requests went to each State.

## What an import produces

**Exchanges.** Each request becomes an Exchange through core's `toExchange`, stored as captured ([ADR 0022](../../docs/decisions/0022-evidence-redaction-optional.md)): cookies and tokens are kept. Identical request and response pairs share one exchange. Static assets are recognised by response content type (`isStaticContentType`) or file extension and are not imported at all unless `--keep-static` is given.

**Target Scopes and Interfaces.** Requests are grouped by origin and base path. A first path segment such as `api`, `rest`, `graphql` or `v2` (and `api/v1`) starts a base path, and requests under it go to a `rest` Interface on a Target Scope for that base URL. Outside a base path, `GET` and `POST` requests that are not JSON or XML go to a `document` Interface (pages), and the rest to a `rest` Interface. An existing Target Scope whose `baseUrl` covers a request is used instead of a new one.

**Operations.** GraphQL, SOAP and JSON-RPC send everything to one address, so what a request calls decides which Interaction it belongs to:

- A GraphQL request (POST with JSON, or GET) goes to a `graphql` Interface, with one Interaction per operation. Its variables and the values written into its document become parameters. A request with only a persisted hash belongs to the operation whose document came with that hash, in this capture or an earlier one, and counts as a query when there is none.
- A SOAP 1.1 or 1.2 request goes to a `soap` Interface, with one Interaction per operation. Its body and header elements and their attributes become parameters. An element that occurs more than once becomes one repeatable parameter.
- A JSON-RPC 2.0 call is a `rest` Interaction with a `discriminator` on `/method`.
- A GraphQL error with the code `FORBIDDEN` is `denied`, `UNAUTHENTICATED` is `unauthenticated`, and errors about the input are `invalid`. Other GraphQL errors without data are `error`, and an answer with both errors and data is `partial`.
- A SOAP Fault with a code that WS-Security defines, such as `wsse:FailedAuthentication`, is `unauthenticated`. Other Faults are `error`, unless the status says more.
- The proposed signature includes what tells the result apart.

Earlier versions put all operations at one address into one `rest` Interaction. An import that has all the requests it was made from replaces it, unless somebody has worked on it or something refers to it. Then it stays, and the report says so.

**Interactions.** A request belongs to an existing Interaction when that Interaction's path template matches the request path and their signatures agree ([ADR 0008](../../docs/decisions/0008-interaction-signatures.md)); when several templates match, the one with the most literal text wins. Otherwise a new Interaction is made with `inferPathTemplate`, so `/api/orders/ord_7c1f00a1` becomes `/orders/{orderId}` on the `/api` Interface. A template made that way takes no plain word for an id (`/issues/gantt` is not an issue), unless the server answers 400, 404, 410 or 422. Parameters come from the path, the query string, headers that browsers do not add on their own, and top-level JSON, form and multipart body members, each with an inline Shape ([ADR 0013](../../docs/decisions/0013-shapes.md)). A later request can add parameters (a query parameter seen only on the second page, say). Shapes are taken only from requests the server accepted, so a value that drew a 400 does not widen a parameter's Shape. Shapes and optional parameters keep growing with later imports until somebody verifies, renames or describes the Interaction. From then on its Shapes stay, and the mapping checks report what does not fit. A change to a Shape alone does not stop it, so verify an Interaction whose Shapes you edited. New Interactions get a `safety` guessed from the method.

**Operations.** An import writes what a `rest` Interaction does (`operation`) only where the model already says which Entity a path is about ([ADR 0035](../../docs/decisions/0035-operations.md#amendment-2027-01-01-importers-write-an-operation-where-the-model-says-enough)). An import creates no Entities and gives no parameter an `entityRef`, so a first import writes none. Once somebody gives a path parameter its Entity, the next import fills in:

| Request | Operation |
| --- | --- |
| `GET` on a path that ends in that parameter, such as `/orders/{orderId}` | `read`, `instance` |
| `PUT` or `PATCH` on it | `update`, `instance` |
| `DELETE` on it | `delete`, `instance` |
| `GET` on the path before the parameter (`/orders`), on the same Interface | `read`, `collection` |
| `POST` on that path | `create`, `collection` |

The Entity is the parameter's. A list is `read`, not `search`, because a method and a path do not show that criteria choose the objects. Nothing is written for other methods, for a path such as `/orders/{orderId}/invoice`, for a collection whose instance paths name two Entities, for an Interaction with a `discriminator`, for an outbound one, or for `document`, `graphql`, `soap` and `websocket` Interactions.

An operation that is there is never replaced, whoever wrote it, so correct one that is wrong and it stays. An Interaction that a person verified or accepted gets none. The operation has no provenance of its own: like `safety`, it is covered by the Interaction's, and the import's report names the Interactions it set. An inferred operation does not count as somebody having worked on the Interaction, so its Shapes keep growing.

A `POST` that asks for another method, in a field or query parameter `_method` or a header such as `X-HTTP-Method-Override`, gets a `discriminator` with it, and the `safety` of the method it asks for. An edit form and a delete button at one address thus become two Interactions. An Interaction in the model that has any other discriminator, such as `grant_type`, matches the requests that carry its value. One without a discriminator, from an import before 2026-12-29, stays as it is and may mix both.

<a id="requests-that-found-nothing"></a>**Requests that found nothing.** Whoever explores an application tries addresses that do not exist. An address whose every request got 404 or 410 makes no Interaction, its exchanges are not stored, and the report lists it. It does count:

- when any State got another answer there, in the same import or in the model, also for another method (`OPTIONS` aside, which many servers answer for every path). `POST /orders` with 404 stays where `GET /orders` works, because it says that the server does not offer it. Import the recordings of all States together, or else a 404 is lost that comes before the file in which another State finds the page;
- when the 404 may be about an id in the path and not about the address, because the same State got no other answer for that id. `/orders/42/invoice` stays when Bob gets 404 for order 42 as well, and is left out when he can read the order. A redirect, mostly to a login page, does not show that he can.

**Words that name a thing.** `/projects/shop/issues` and `/projects/vault/issues` are one Interaction with the parameter `projectId`, but neither path shows that `shop` is a value. The importer finds out from the pages below:

| | |
| --- | --- |
| Two words are values when | They follow the same segment and share at least three names below them, such as `issues` and `wiki`, and at least half of the names of the word that has fewer. If the segment before them is no plural (`admin`, `settings`), five. |
| A word is a value also when | The answer to its own path has it as an id, as `/t/acme` that answers `{"id": "acme"}`, or it follows a plural and some answer has it as the id of such a thing, as in `/members/u_marco`. Ids are members such as `id`, `uuid`, `slug`, `sku` or `orderId`. What an id belongs to is read from its own name (`memberId`), from the member that it is in (`{"members": [{"id": …}]}`) or from the address that answered (`/members`), so a menu that lists `{"id": "billing"}` says nothing about `/accounts/billing`. An answer counts for its own path on its Target Scope only, and its ids count for paths on every one. |
| Another word joins them when | Half of the names below it are below them too. |
| Never values | Names that any collection has (`new`, `edit`, `search`), stand-ins (`me`, `current`) and versions (`v2`). They do not count as shared names either. |
| Each value has | Its own Observation per State, disposition and status, with the word as an Input and in the name. So the model shows that Rita reads one project and is refused another. |

The words are kept on the Target Scope, under `extensions["x-wasms-import"].pathWords`. The evidence often comes with a later capture. The import then gives the Interactions of earlier ones the parameter, and combines those that become the same: one stays, the others are deleted, and references to them follow. Interactions that somebody has edited or verified stay as they are. The report names the words, so check them there.

Not found: words with fewer pages in common (wiki pages, say), words directly below the base URL, and values with a file extension (`/issues/12.atom`).

**Decisions.** The importer follows the mapping decisions in the model: templates, operations, results, and requests to skip ([ADR 0031](../../docs/decisions/0031-mapping-decisions.md)). `map_traffic` of [`wasms mcp`](../mcp/README.md#mapping-traffic) makes them. From code, `planDecisions(documents, exchanges, decisions)` plans them over stored exchanges.

**WebSockets.** HAR 1.2 has no place for WebSocket messages. Chrome's developer tools and `wasms-constructor` write them as `_webSocketMessages` beside the request that opened the connection, and the importer reads those. They go to a `websocket` Interface on the Target Scope of the pages, since `wss://shop.test` and `https://shop.test` are one server.

- There is one Interaction for each kind of message and direction. The kind is the value of a member such as `type`, `event` or `action`, which becomes the `discriminator`. JSON without one is `message`, and other messages are `text` or `binary`. The other members become parameters.
- An Interaction in the model is the same one when its path, direction and discriminator agree, whatever its `messageName`. One that somebody wrote without a discriminator is the same when its `messageName` is the kind.
- A message from the client gets an Observation for each State and result. The result is read from the next message of the server: an error (its type says so, or it has `error`, `ok: false` or `success: false`) is `denied`, `not-found`, `invalid` or `error` by its words and codes, and anything else is `allowed`. That is a guess, since nothing ties an answer to a message. Without an answer it is `other`.
- A message from the server is `allowed` for each State that received it.
- The evidence is the request that opened the connection, with up to 256 KB of its messages. Its query, which often holds a ticket, is in the evidence only.
- Of the mapping decisions, `skip`, `no-fit` and `session` apply to WebSockets too.
- Where a server refused the connection to somebody, the request that opens it is an Interaction of its own, such as `Connect to /ws/admin`: a `GET` on the `rest` Interface, told from an ordinary one by its `Upgrade: websocket` header, with an Observation for each State that was refused or got a connection. Its query and the `Sec-WebSocket-*` headers are in the evidence only. A connection that only got 404 is [left out](#requests-that-found-nothing) like any other request.
- The mapping checks leave WebSockets out. Another connection without messages in the capture is skipped, and the report says so.

**Auth Schemes.** The model's Auth Schemes with `sessionIdentifiers` are used when it has any. Otherwise the importer infers them from the traffic, with lower confidence, for a person to review:

- a `session-cookie` scheme for cookies that a response sets and later requests send back, if they are HttpOnly or named like a session (`sid`, `session`, `auth`, `token`). `rotation` is `per-response` when a response replaces the value mid-session, otherwise `on-login`;
- the cookie's attributes (`SameSite`, `Secure`, `HttpOnly`, `Domain`, `Path`);
- `companionTokens` for CSRF cookies whose value a request echoes in a header (`XSRF-TOKEN` in `X-XSRF-TOKEN`), and for values that a page held in a hidden field or a `meta` element and an accepted request sent back in a field or header. A scheme that an earlier import inferred and nobody has verified gets them from a later capture as well;
- `bearer-token` and `basic` schemes for those `Authorization` headers;
- a `ws-security` scheme when a SOAP header has a `wsse:Username`. It is also added to a model that has other Auth Schemes;
- `unauthenticatedSignature: $statusCode == 401` when any response is a 401.

**States.** Requests are taken in time order and attributed through the session values they carry, which are hashed (sha256) and never written to documents:

- a request with no session value is **Anonymous**. When such requests send something that may say who they are from, such as a header `X-Api-Key`, the report names it. Add an Auth Scheme for it, or decide with `session` in `map_traffic`;
- a SOAP request belongs to the user that its WS-Security header names, whatever cookie it sends;
- a successful sign-in (a body with a user field such as `email` or `username` and a password field, or HTTP Basic) makes the session values its response issues belong to that user, who gets a Principal and a State named after them;
- a sign-in is refused when the answer, or the page that it redirects to, asks for the password again, or when the redirect ends at a sign-in page. It makes nobody a user. A refusal in another form, such as a JSON body with an error and a new session cookie, is not recognised;
- a value a response issues on any other request (session rotation) belongs to whoever sent that request, except on a sign-out. That is a request to an address such as `/logout` or `/users/sign_out` that clears the session cookie or replaces its value. A page that only asks whether to sign out does not count;
- a value that matches nothing goes to an **Unattributed** State, for a person to sort out. That includes a session given to a visitor without one: if the visitor signs in in a way the importer does not recognise (single sign-on, say), its later requests must not count as Anonymous. When a recognised sign-in is sent with such a session, the requests before it are Anonymous.

**States named by the recording.** Session values cannot tell a visitor's session from that of a user whose sign-in was not captured. A tool that records each State apart knows more. It can write a file beside the capture, named like it with `.context.jsonl` in place of `.har`, with one JSON object per line:

```json
{"entry": 0, "state": "Anonymous"}
```

`entry` is the index of the HAR entry, and other members are ignored. The import finds the file by itself. `--state <name>` does the same for a whole file from any tool. With a name:

- the request belongs to the State of that name, which is created when the model has none. If its session belongs to a State that an earlier import named after its user, that State is used, unless someone else signs in later in the recording;
- requests before the State's first recognised sign-in still count as Anonymous when they carried no session, or one that the recording shows being given to a visitor. One from before the recording may be signed in already, so its requests stay with the State;
- the user who signs in becomes the State's Principal. If the State already belongs to another user and the model knows the one who signs in, the requests after that sign-in go to the State of the user who signed in, and the report says so. Requests with a session that is known to be another user's go to that user as well;
- requests after a sign-out are Anonymous until the next sign-in, or until a request that may be one without a user name (single sign-on, say), from which the name counts again;
- a State keeps its requests when the sign-in is refused, and when the model does not know the name, which may be another name of the same user. The report lists these sign-ins;
- `Anonymous`, `Unauthenticated`, `Logged out`, `Guest` and `Public` mean that nobody was signed in, unless the model has a State of that name with an account. Only the whole name counts, so `Public API user` is a State of its own;
- `Anonymous` covers requests with a session of a visitor. If a sign-in was seen with that session, it belongs to that user.

The hashes attributed to a State are kept on it, under `extensions["x-wasms-import"].sessionHashes`, so a later capture without the sign-in (a Burp history of the same session, say) is still attributed. A hash is kept on one State: when another user signs in with the same session, it moves to theirs.

**Observations.** Requests are grouped by Interaction, State, disposition and status, and each group is one Observation, with `origin: observed` and `verified: false`. It holds Inputs read from the first request (values of parameters named like passwords, secrets, tokens or signatures are left out), a `response` block with the status, content type, an inline body Shape merged over every JSON response of that Interaction and status, the redirect location, and a proposed signature, and evidence links to the first and latest exchange. The disposition comes from the Interface's default signatures and its Auth Schemes' unauthenticated signature (core's `classifyExchange`), then from the status code. A redirect to a login page counts as `unauthenticated`.

**Re-import.** Importing traffic again matches existing Interactions and Observations instead of creating new ones. An Observation whose latest linked exchange is already the newest in the new traffic is left alone, so importing the same file twice changes nothing; otherwise the newest exchange becomes its `latest` evidence.

**Mapping checks.** The report ends with how many of the captured requests the model explains, and what is wrong with the others ([rules](../../docs/lint-rules.md#mapping-checks-wasms-m002--wasms-m007)):

```text
mapping: 57 of 59 exchanges pass
left out of Observations: POST /api/session: password
error  WASMS-M003  POST /api/import: Not modelled: the body (application/xml) (2 exchanges, such as sha256:3f9a01c2b7d4…)
```

## From code

```ts
import { readFile } from "node:fs/promises";
import { importIntoStore, parseHar, planImport, readContext } from "@wasms/import";
import { SqliteStore } from "@wasms/store";

const store = await SqliteStore.open(".wasms/store", { create: true });
const entries = parseHar(await readFile("capture.har", "utf8"));
const states = await readContext("capture.har"); // undefined without a context file
const { report, changeset } = await importIntoStore(store, "shop", entries, { format: "har", actor: "alice", ...(states && { states }) });
```

`inferOperation(graph, interaction)` returns the operation the rules above give an Interaction, or undefined, and `inferOperations(graph)` sets it on every Interaction that lacks one.

`planImport(documents, entries, options)` does the work without touching a store or the disk. It returns the documents to write (new and changed, in full), the exchanges to store and a report, so other callers (the MCP server, the Burp extension) can apply the plan their own way. `importIntoFolder` applies it to an application folder. `parseBurpXml` reads a Burp XML export (base64 or plain items, chunked and gzip, deflate or br bodies) into HAR entries. A body that would decompress to more than 64 MiB is kept compressed.

## Limits

- WebSocket messages that are not JSON objects are told apart by direction only, as `text` or `binary`. That includes the packets of Socket.IO.
- A Burp XML export has no WebSocket messages.
- The operations of a GraphQL batch become Interactions of their own, with the exchange as evidence for each. That they were sent together is not in the model. An operation that cannot be read is reported by the mapping checks.
- GraphQL file uploads, `application/graphql` bodies and SOAP attachments are not recognised. They become `rest` Interactions.
- When an earlier import modelled the parts of a SOAP element and a later capture repeats the element, the parts stay and the mapping checks report it. Model it as one repeatable parameter by hand.
- WS-Security tells users apart by `wsse:Username` only, not by a certificate or a SAML assertion. Observations that an earlier version gave to Anonymous stay there; import the capture into a new application to correct them.
- A status from 400 up that says neither who was refused nor what was wrong with the request, such as 409, is `other`.
- A disposition from a status code cannot tell an authorization denial from a missing record: a 404 for another user's object is recorded as `not-found`. Correct it, or add `defaultSignatures` to the Interface before importing.
- No Roles, Workflows or Entities are created, and no parameter gets an `entityRef` or a `default`. An `operation` is written only once a person or another tool has given a path parameter its Entity. A sign-in is recognised but not turned into a login Workflow, so States with a Principal are reported by `WASMS-L203` at the `scan-ready` level.
- Interactions get no description, so each new one is reported by `WASMS-L101` at the `mapped` level until a person describes it.

## OpenAPI

```bash
npx wasms import openapi api.yaml --app shop                 # OpenAPI 3.0 or 3.1, JSON or YAML
npx wasms import openapi api.json --app shop --base-url https://shop.test/api   # for relative servers
npx wasms export openapi --app shop --out shop.openapi.yaml  # or a folder: wasms export openapi models/shop
```

`wasms import openapi` takes `--store`, `--out`, `--pending`, `--name`, `--actor` and `--message` as the traffic importers do. `planOpenApi(documents, spec, options)` is pure, like `planImport`. `importOpenApiIntoStore` and `importOpenApiIntoFolder` apply it, and `parseOpenApi` reads the file. When an import (of traffic too) or `wasms verify` changes a folder, every document ends up in the file named by its id, and a file with another name is removed once its document is written.

**What an import produces.** Everything is written with `origin: documented` and `verified: false`.

- **Target Scopes and Interfaces.** Each server URL becomes a Target Scope, with variables replaced by their defaults, and a `rest` Interface on it, unless the model already has a Target Scope that covers it. Operation and path-level servers are used where given. A relative server URL is joined to the model's only origin, or needs `--base-url`.
- **Interactions**, one per operation:
  - `summary` becomes the name (otherwise `METHOD /path`), `description` the description, the first tag the group, and `operationId` and the success response's media type go into the representation.
  - Path, query, header and cookie parameters become parameters. Path-level and `$ref` parameters are resolved, and `Accept`, `Content-Type` and `Authorization` headers are left out, as OpenAPI says.
  - The request body takes one media type: JSON first, then form, then multipart. Its top-level members become body parameters, as traffic import makes them. The other media types are listed under `extensions["x-wasms-openapi"].otherRequestTypes`. A range such as `*/*` is listed there too, and the body is modelled as `application/json` when its schema is an object or an array, or else as `application/octet-stream`. Members are required only when the spec says `requestBody.required: true`, since OpenAPI's default is false.
- **Shapes.**
  - Schemas become inline Shapes. `format: uuid`, `date-time` and `date` give `uuid` and `datetime` Shapes, `binary` a `binary` Shape, and `password` (or `writeOnly`) a string with `tracking: secret`.
  - `allOf` merges objects. A `oneOf` or `anyOf` of objects becomes one object whose members are all optional; other mixes become opaque, with a note. `nullable` and 3.1's `type: [x, "null"]` make a required member `nullable`. An optional member stays `optional`.
  - A component schema referenced from a parameter or a request body member becomes a standalone Shape (`shapeRef`), named after the component. In responses, which live under an extension that references are not followed into, component schemas are copied inline. The exception is one that refers to itself, which stays a standalone Shape. A schema elsewhere in the document (`$defs`, say) that refers to itself becomes opaque where it repeats, with a note.
- **Responses.** A spec has no States, so it creates no Observations. Its responses (status, description, media type, body Shape) and each operation's security are kept on the Interaction under `extensions["x-wasms-openapi"]`, and `wasms export openapi` writes them back.
- **Auth Schemes.** Security schemes map as follows:
  - HTTP bearer and basic, OAuth 2.0 and OpenID Connect become `bearer-token`, `basic`, `oauth2` and `oidc` schemes. OAuth flows fill `oauth2.tokenEndpoint`, `authorizationEndpoint` and `grantTypes`.
  - An API key in a header or query parameter becomes `api-key`, and an API key cookie becomes `session-cookie`.
  - A scheme whose operations document a 401 gets `unauthenticatedSignature: $statusCode == 401`.
  - An Auth Scheme already in the model with the same session identifier is reused.
  - A security requirement whose schemes all have no WASMS form (`mutualTLS`, say) is left out, with a note. It is never recorded as anonymous access.

**Over a model built from traffic, and re-import.** An operation whose signature matches an Interaction already on the Target Scope ([ADR 0008](../../docs/decisions/0008-interaction-signatures.md)) does not create one:

- **From traffic or by hand:** the Interaction keeps its name, path template, parameters and Observations. The spec fills in what it lacks: a description, the `operationId`, the response media type, the group, parameters the traffic never sent, parameter descriptions, and an `operation` under the rules [above](#what-an-import-produces). It also adds `{ origin: documented, source: "wasms import openapi" }` to `provenance.corroboratedBy`, so `wasms verify` counts the Interaction as recorded by two independent sources. Auth Schemes and Shapes the spec matches are corroborated the same way.
- **From an earlier import of a spec:** the Interaction is refreshed from the spec, keeping its id, its Observations and an `operation` it has. Its parameters are replaced by the spec's, so an `entityRef` given to one of them is lost, and such an Interaction gets no operation from an import.

Importing the same spec twice changes nothing. On the shopfront capture, the spec in `test/fixtures/shopfront.openapi.json` matches 17 of its 18 operations. The 18th, `PUT /cart/items/{sku}`, is one the capture never used.

**Export** (`exportOpenApi(graph)`) is one-way and lossy: it covers REST only ([plan-0.6.md](../../notes/plan-0.6.md), F24).

- Each `rest` Interaction becomes an OpenAPI 3.1 operation. Body parameters are rebuilt into a request body schema from their body paths.
- Responses are the documented ones, plus a response for each status only the Observations show, with the Observations' body Shape.
- Security comes from the operation's recorded security, or else the Interface's Auth Schemes. It is optional (`{}`) when an anonymous State was allowed. A recorded requirement that names only Auth Schemes with no OpenAPI form is left out and reported, since `{}` would mean anonymous access.
- Standalone Shapes become `components/schemas`.
- The Target Scope with most operations gives `servers`; paths on other Target Scopes get their own `servers`.
- The report lists what is left out: `document`, `graphql`, `soap` and `websocket` Interactions, a second Interaction on the same method and path (WASMS tells them apart by discriminator or request type), discriminators, Auth Scheme types with no OpenAPI form, and the States, Principals, Roles, Findings, Workflows, Entities, Controls, Contexts and Observations OpenAPI has no place for.

A spec imported and exported comes back with the same operations, parameters, request bodies, responses and security. The YAML test spec `test/fixtures/bookshop.openapi.yaml` checks this, and importing the export gives the same Interactions again. Lost on the way:

- descriptions on `$ref`s, and the names of component schemas used only in responses (they come back inline);
- the bodies of request media types other than the one modelled;
- examples beyond five, `readOnly` and `writeOnly`, and string formats other than those above (kept as `format`, but not checked);
- whether an optional member may also be null.

## Tests

`test/fixtures/bookshop.openapi.yaml` (OpenAPI 3.0, YAML) exercises the spec mapping, and `test/fixtures/shopfront.openapi.json` (OpenAPI 3.1, JSON) documents the shopfront API for importing over its traffic. Both were written for these tests. `test/fixtures/` also holds real traffic from the `shopfront` test application (`~/projects/wasms-targets`): `shopfront-session.har` (an anonymous visitor, then Alice and Bob signed in, 66 requests), `shopfront-revisit.har` (a later, overlapping capture) and `shopfront-burp.xml` (six of Bob's requests as a Burp export). `test/record-shopfront.mjs` recorded them; run it against a freshly restarted shopfront to record them again.
