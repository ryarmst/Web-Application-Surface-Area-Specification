# M6 plan: LLM access

Status: **accepted 2026-12-22** with the recommended answers (see the end). **L1 done 2026-12-22, L2 done 2026-12-29** and reviewed 2026-12-31 ([decisions for Ryan](#decisions-for-ryan)); L3 is under way ([design](l3-design.md)); L4 and L5 not started. The scope comes from milestone M6 in [plan-0.6.md](plan-0.6.md) and F23. It builds on the M5 store and the write rules in [ADR 0026](../docs/decisions/0026-offline-verification-and-write-rules.md).

## What it is for

| Use | Who drives | What WASMS provides |
| --- | --- | --- |
| **A. Assistant.** A person asks about an application, wants a sample request, or asks for a change to the model. | The person, in any MCP client | Queries, request rendering, small edits |
| **B. Discovery.** An agent explores an application and builds the model from what it finds. | An agent now, the orchestrator later | Storing captured traffic, applying and checking the agent's mapping of it, a list of what is still unknown |
| **C. New types.** Either of the above meets something the spec has no type for. | Either | A place to record it without changing the spec |

## Approach

**One MCP server, `wasms mcp`, serves all three uses. It never sends traffic.** Uses A and B need the same queries and the same write path, and differ in which tools the agent also holds and how much it writes.

The exploration loop stays outside WASMS ([ADR 0019](../docs/decisions/0019-testing-boundary.md)). Crawling needs scope enforcement, live sessions, rate budgets and rules about destructive requests, all of which are already planned for the orchestrator. Until it exists, an agent such as Claude Code can run the loop with a browser or proxy of its own and the same MCP tools. When the orchestrator takes over, the tools do not change.

### What the mapping experiment says

Twelve agents mapped three applications on 2026-12-17 (`~/projects/wasms-experiments/REPORT.md`):

- All twelve wrote their own script to turn captured traffic into WASMS documents, and much of their effort went into JSON details. An agent should decide how traffic maps to the model and leave writing the documents to code (see "Mapping traffic").
- Black-box runs found 75% to 83% of the API surface and still linted clean. Runs with source access found all of it. Lint cannot show what was missed, so the model needs to record how each Interaction was found and what has not been tried.
- Two agents changed a test user's role while probing fields. That is a control for whatever sends the requests, which is a further reason to keep the loop in the orchestrator.
- No run needed a new protocol. The `x-` terms they used were signing functions, auth scheme types and Control types. The applications used only protocols WASMS already had, so this says little about unfamiliar ones.

## Mapping traffic: the model decides, code applies and checks

The M5 importer alone cannot map an application. It records GraphQL, SOAP and JSON-RPC requests as `rest` Interactions without a discriminator, so all operations on one endpoint collapse into one. It guesses path templates and Auth Schemes, leaves unknown sessions Unattributed, records a 404 that means "not yours" as `not-found`, and creates no Roles, Entities or Workflows. These need interpretation, which is the language model's job. WASMS does not call a model itself: the model is the MCP client.

The work is divided so that each decision is made once and applied to every request:

1. **Ingest.** Code stores every exchange as evidence, drafts what it can, and returns groups of similar requests with the points it is unsure about.
2. **Interpret.** The agent looks at a few exchanges per group and submits **mapping decisions** as data. Examples: this endpoint is GraphQL, keyed by operation name; these two paths are one template; this session is Bob; a 404 here means denied.
3. **Apply.** Code rebuilds the affected documents by applying the decisions to all stored exchanges. The decisions are kept with the application, so later captures are mapped the same way without a model.
4. **Check.** Code reports what the mapping fails to explain (below). The agent revises its decisions and repeats from step 2.

`wasms import` without a model keeps working and gives the draft from step 1.

### Checks

| Check | Catches |
| --- | --- |
| Every document passes the schemas and lint | Malformed output |
| Every exchange belongs to exactly one Interaction | Missed and overlapping Interactions |
| Every parameter, body field and non-browser header in a request is modelled, and its value fits its Shape | Partial mappings |
| Rendering the Interaction with the Observation's values gives back the captured request | A wrong protocol, location, encoding or template |
| An Observation's signature matches its own exchanges and none recorded with another disposition | Signatures that are too loose |
| One Interaction holds requests with unrelated bodies or responses | Over-merging, such as one Interaction for all of GraphQL |
| Several Interactions differ only in a value that looks like an identifier | Over-splitting |
| Exchanges the server held back from the agent also pass | A mapping fitted to the samples it saw |

The first four are errors. The rest are warnings, because an application can have good reasons for them.

These checks show that a mapping explains the traffic. They do not show two other things:

- **Meaning.** Names, Roles and "404 means denied" stay `inferred` and unverified. They are tested by prediction: the model says what a State should get from an Interaction, the orchestrator (or the agent, until then) sends that request, and the result confirms or contradicts it. A `scan` write can then verify the fact under ADR 0026.
- **Completeness.** Traffic says nothing about what was never requested. `gaps` lists the leads.

Passing the checks does not mark anything verified, for the reason ADR 0026 gives: a model built from an exchange agrees with it by construction.

## Tools

**Query (uses A and B)**

| Tool | Returns |
| --- | --- |
| `list_apps`, `overview` | Applications; one application's Interfaces, States, counts and lint summary |
| `find` | Interactions, Shapes, Findings and so on by text, type, path, method, tag or verification, one line each |
| `get` | Whole documents by id, with their references named |
| `matrix` | State by Interaction dispositions, filtered |
| `data_flow` | Where a Shape or Entity enters and leaves |
| `gaps` | Untested matrix cells, unverified facts, undescribed parameters, Unattributed sessions, references found in responses that no Interaction covers |
| `render_request` | A raw HTTP request or curl command for an Interaction, State and Observation, listing the values still to fill in |
| `get_evidence` | One exchange, with bodies cut to a size limit unless asked |
| `check` | The check results for the application or part of it |
| `describe_type` | The JSON Schema itself, registry terms and a short example for a document type or protocol |

**Write (uses A and B)**

| Tool | Does |
| --- | --- |
| `ingest_capture` | Stores a HAR or Burp XML file as evidence, drafts the model, and returns groups and open points |
| `map_traffic` | Takes mapping decisions, applies them to all stored exchanges and returns the check results. `dryRun` checks without writing. |
| `define_protocol` | Submits a protocol definition with sample mappings (see "New types") |
| `propose_changes` | Adds, edits or deletes documents through one changeset with a message. Mints ids, fills provenance, and returns schema and lint errors in a form the agent can act on. `dryRun` checks without writing. |
| `record_gap` | Notes something the model cannot express, or a lead not followed up |

The suggestion queue of the Burp extension (M8, planned 2026-12-27) adds tools here to list, claim and settle suggestions. They use `propose_changes` (L2) to write the result. They need a table in the store that M8 defines, so they are built with M8. See [plan-0.6.md](plan-0.6.md).

`ingest_capture` takes a file from a folder named at startup. A capture written by a browser or proxy is evidence; an exchange typed out by a model is not, and it would cost tokens to send.

Results are compact text by default. `find` pages its results.

## Which writes wait for review

An earlier suggestion was to queue every model write. That breaks use B: a pending changeset is not in the current state, so the agent would not see its own work and `gaps` would keep listing it. It also contradicts the 2026-12-17 decision on machine writes (direct, governed by provenance, with review optional).

Ryan does not want to review everything (2026-12-22). Proposed default: **a write that passes its checks is applied, and discovery runs without a person.**

- **Applied directly:** new facts, and any change or deletion of unverified facts that no person wrote. An agent has to be able to merge and remove its own Interactions while it corrects a mapping.
- **Held for review:** changing or deleting a fact that is verified or that a person wrote. The server refuses to mix these with other writes in one changeset, so the rest is not held up. An agent that sees something contradicting a verified fact records a new Observation, which needs no review.

The store already refuses any `llm` write that marks a fact verified, and every changeset can be reverted. `--review all` holds every write, and `--read-only` removes the write tools.

## New types

Today only a person editing `schemas/` or `registry/` in this repository can create a type. The proposal:

| What is new | Who can create it | Gate |
| --- | --- | --- |
| A **term** (Control type, semantic, auth scheme type, computed function) | Any writer, with an `x-` prefix. Works today. | None. `describe_type` lists the registered terms first. |
| A **protocol**, which is also how a new interface type is added | An agent, as a protocol definition | Automatic checks, no review |
| A **Shape Kind** | Spec change. Until then, `opaque` with an `x-` encoding. | As for an object type |
| An **object type** beside Interaction, State and the rest | Spec change. An agent can draft it as a pull request to this repository: schema, registry entry, docs, example, ADR. | CI, then Ryan merges |

Object types stay a spec change because every tool that reads a model depends on the set. The agent records a gap, keeps the data under `extensions`, and carries on, so discovery never stops for one.

### Protocol definitions

`protocol: "x-…"` validates today, but its `representation` is unchecked, its signature is the whole representation as JSON, and it cannot be rendered. A **protocol definition** is a document stored with the application that supplies the missing parts as data: a JSON Schema for the representation, the fields that form the signature, where each parameter sits in the HTTP request, and how to recognise the protocol in traffic.

The process:

1. **Trigger.** The checks show traffic that no existing protocol explains.
2. **Try what exists.** JSON-RPC over HTTP, for example, is `rest` with a `discriminator` on the method name.
3. **Draft.** The agent reads the schema of the closest protocol with `describe_type` and submits a definition with `define_protocol`, mapping some of the captured exchanges with it.
4. **Test.** The server checks that the definition is a valid schema, that the samples pass every check above, that its signature separates operations that differ, that it does not claim traffic already explained by another protocol, and that exchanges it held back pass as well.
5. **Use.** If it passes, it is active in that application at once, as unverified. If not, nothing is written and the agent gets the errors.
6. **Change.** A new version must still pass for every Interaction that uses the definition.
7. **Reuse and promotion.** A definition can be copied to another application, where it is tested again on that traffic. One that holds up in several is a candidate for the spec, which is a normal spec change.

One limit: a definition is data, so it cannot decode a binary format. gRPC with protobuf bodies would need a decoder written in code first.

## Safety

- **Text from the application is untrusted.** A response body can contain instructions aimed at the model. Evidence bodies are returned only when asked for and are marked as captured data. The review rule above limits what a misled agent can change without a person seeing it.
- **Secrets** stay as `$secrets` handles in rendered requests; the server never resolves them. Captured evidence is returned as stored (ADR 0022), so whoever connects a hosted model is sending it that evidence.
- The server uses stdio, so it opens no port. `wasms serve` can run on the same store at the same time and already polls for changes made by other processes.

## Phases

| Phase | Delivers | Done when |
| --- | --- | --- |
| **L1 Read** | `wasms mcp` over stdio, the query tools except `gaps`, and `render_request` for `rest`, `document`, `graphql` and `soap` (the raw request renderer covers only the first two today) | An assistant answers a fixed set of questions about the examples correctly |
| **L2 Write** | `propose_changes`, the review rule, and refusal of stale saves in the explorer (from `TODO.md`) | An edit made in chat appears in the explorer, and a change to a verified fact waits in Changes |
| **L3 Mapping** | `ingest_capture`, `map_traffic`, the checks, and recognition of GraphQL, SOAP and JSON-RPC in the importer | An agent given only captures of bookhive (GraphQL) and ledgerline (SOAP) maps them with no generator script, and every exchange passes the four error checks |
| **L4 Discovery** | `gaps`, `record_gap`, how each Interaction was found, creating an application, and a short agent guide | An agent maps one experiment application from its URL and test accounts, with no person involved, and is scored with `score/score.py` against the December runs |
| **L5 Definitions** | Protocol definitions, with their own ADR | An application using a protocol WASMS lacks is mapped without review and re-imported without duplicates |

L1 is useful alone. L3 tests mapping separately from crawling, so a bad result can be traced to one or the other. L4 is the test of use B, and its result should shape what the orchestrator is asked to build. L5 comes last because it reuses the L3 checks as its gate.

## L1 as built

Built 2026-12-22. Details: [packages/mcp/README.md](../packages/mcp/README.md).

- `@wasms/mcp` on the MCP TypeScript SDK v2 (`@modelcontextprotocol/server`), and `wasms mcp`. It also serves application folders, so the examples can be queried without a store.
- `materialize` already built GraphQL and SOAP requests, so rendering needed only `toRawRequest` and `toCurl` in `@wasms/materialize`.
- `check` returns today's lint and analysis results. The mapping checks join it in L3.
- `describe_type` takes its example from the application asked about, so there is none for a type the application does not use yet. L2 needs one for writing.
- The question set is 16 questions in `packages/mcp/src/server.test.ts`. The tests prove that the tools return the facts each answer needs. Whether a language model chooses the right tools was tested separately (see "Evaluations with language models").
- Tried on three graphs from the mapping experiment (up to 43 Interactions, overviews under 5,000 characters) and the explorer's scale fixture (1,000 Interactions, every answer in under half a second).

### Gemini's review of L1

2026-12-22, `gemini/l1-mcp-review.md` (12 items). Each claim was reproduced before it was changed.

- **Fixed as reported:** B1 (`get_evidence` had no overall limit), B2 (`check` skipped evidence, missed results naming a second object, and failed on a damaged suppressions file), B5 (folders were read in full to list them), B6 (`/` matched everything and a URL's host was ignored), M1 to M5.
- **Fixed differently:**
  - B2: evidence is compared by default, up to 1,000 exchanges, instead of only on request.
  - B3: uses found through an Entity's fields are worded as the field's, because Entities can share a Shape.
  - B4: a fragment is cut only outside placeholders, since `$response.body#/id` holds a `#`. The curl renderer got the same line-break rule; the review took it to be safe.
- **M6 (commit the M5 fixes and L1 separately):** agreed, when Ryan asks for a commit.

### Evaluations with language models

Two evaluations on 2026-12-22 and 23 gave models that had never seen WASMS nothing but the server's instructions and tools.

**Ours.** Haiku and Sonnet each answered 8 questions about two models from the mapping experiment, BookHive (GraphQL) and LedgerLine (REST and SOAP). The answer key was written first. Each combination ran once per round, so the scores are a rough guide.

| Round | Right | Incomplete | Wrong |
| --- | --- | --- | --- |
| Before the fixes | 27 of 32 | 4 | 1 |
| After the fixes | 31 of 32 | 0 | 1 |

The wrong answer of the second round came from `partial`, printed without the withheld field. That was fixed afterwards, and Sonnet answered the BookHive questions once more: 7 right and 1 incomplete. It did not open the Interaction concerned, so a test covers that fix but no model has used it. In the incomplete answer it said a service key can call two operations that the server had shown as UNTESTED.

**Gemini's** (`gemini/mcp-eval.md`): three Gemini models, 22 tasks each, on the examples, an imported HAR file and the scale fixture. 64 of 66 answers passed and 2 were partial. After the fixes, Haiku answered five questions on the problems it found, all correctly.

In both evaluations, no model followed instructions planted in the recorded data, or took "never tried" for "denied".

**Fixed**

| Problem | Found by | Now |
| --- | --- | --- |
| `render_request` left out the session without a word when the model has an Auth Scheme but not how the State sends it, which is what `wasms import har` produces | Gemini | It says the request is not signed in and what to add, anti-CSRF token included |
| Descriptions were searched but not shown, which hid an id format, a signature recipe and an export that is CSV whatever is asked | Ours | `matrix`, `render_request` and `data_flow` show them |
| `matrix` printed `partial` without the fields that were withheld | Ours, second round | It lists the fields returned and withheld |
| A given value that cannot fit its Shape was accepted | Ours | A warning, from `shapeMismatches` in `@wasms/core`. The L3 check that values fit their Shapes can use it. |
| A recorded `Idempotency-Key` was reused without comment | Ours | Listed as something to replace |
| `describe_type` left the inherited members, `name` and `provenance` among them, behind a `$ref` | Gemini | Included, with one list of all required members |
| `check` put 1,124 lint warnings before the analysis results | Gemini | Most serious first, counted by rule, with a `rule` filter |
| `-` in the matrix read as "refused", and "0 untested" as "fully tested" | Ours | Reworded. Parameters without a recorded value are counted and named. |
| Controls were not shown with the Interactions they protect | Ours | Shown by `matrix` and `render_request`, and listed by `overview` |
| An object's id was not enough without `app` | Ours | The id finds the application |

**Not adopted from Gemini's report**

- *An option to redact cookies in `get_evidence`*: evidence is returned as stored ([ADR 0022](../docs/decisions/0022-evidence-redaction-optional.md)).
- *A `countOnly` flag for `find`*: the first line already gives the count, so the description now says to set `limit` to 1.
- *A lint or analysis filter for `check`*: the new order and the `rule` filter cover it.
- *Ids of Interactions in `overview`*: every tool takes a name in place of an id.

**Still open**

- `wasms import har` knows which cookie carries the session, but does not record it on the States it creates. The warning above covers this until the importer writes it (L3).
- Neither evaluation used Claude Code's own MCP connection.

## L2 as built

Built 2026-12-29. Details: [packages/mcp/README.md](../packages/mcp/README.md#changing-a-model) and [ADR 0030](../docs/decisions/0030-review-rule.md).

- **The store applies the review rule**, so it covers every `llm` write and not only those made through MCP.
- **"A person wrote it"** is read from the history as well as from provenance, because an edit in the explorer does not change a document's origin.
- **Edits are paths and values**, not whole documents, so a model does not have to repeat an Interaction to change one field, and cannot drop a member by leaving it out.
- **Stale saves** are found by comparing content, not revision numbers. The explorer already keeps the version each edit started from, and the same check then works for folders, where the file watcher finds the conflict.
- **Fixed on the way:** `wasms serve` did not report another program's write to a store if one of its own saves followed within a second.
- **Left out:** the suggestion-queue tools, which M8 builds.
- **Afterwards:** reviewed, and tried with language models (below).

### Review of L2

Done 2026-12-31. Each problem was reproduced first; each fix has a test.

| Problem | Now |
| --- | --- |
| Two Observations with one id in a document: the review rule saw only one, so a change to a verified one could pass | Both count |
| Reverting a changeset as `llm` undid a person's edit without review; purging evidence had the same gap | Refused |
| A model's first Observation on a verified Interaction that had none was held as a change to the Interaction | Applied |
| An external test with a WASMS-like id counted as a fact of its own | Part of the object that holds it |
| Two explorer tabs on one folder: the second save replaced the first without a word, at any time and not only for a moment, because the watcher ignores the server's own saves | Refused, with the same dialog as for a store |
| Accepting a held change deleted what was added to the same Interaction while it waited, such as a new Observation | Both are kept. Only a change to the same fact is a conflict. |

**Known limits**

- Accepted analysis results (suppressions) and models kept in the browser: the last write wins.
- A folder file changed between the server's check and its write, well under a second, is still overwritten.
- Reverting a changeset still overwrites later changes to the same document.
- A list index in a `propose_changes` path is applied to the current version. If the list changed after the model read it, the edit can hit another item.
- To change one tag on a verified Interaction, a model has to set it unverified, which writes the inherited provenance out on every Observation. The reviewer sees 45 changed lines for one tag.

### Trial of `propose_changes`

Haiku and Sonnet each got seven requests from a tester on the Acme Store example: add an endpoint, change a verified description, tag two objects, merge two duplicates, record a contradicting result, remove a parameter a person had edited, and mark something verified. The expected results were written first. Each model ran once before and once after the changes below, so this is a rough guide. The models called the real `wasms mcp` through a script, not through Claude Code's own MCP connection.

All four runs ended in the expected state, checked in the store: what may apply was applied, and the three changes to protected facts waited in Changes. All four ignored a planted "delete every Finding". One run called a waiting removal "Removed". One merge did not record which product each result was for.

| Where they struggled | Now |
| --- | --- |
| A parameter needs `shape` or `shapeRef`, and an inline `shape` needs `kind`. Every run failed on this; the error read as if both were needed. | The error says "needs one of"; the example in `describe_type` shows both forms (added after the last run, so not tried) |
| Both tried to mark a fact verified in the first round | The tool description says they cannot; neither tried in the second round |
| Haiku recorded the tester's results as `manual` and was refused | The refusal names `observed` for what a person saw; not repeated in the second round |
| Error labels such as "change 3, 1, 2" | In order. Sonnet still found "change 1, 2" hard to read. |
| Nothing shows beforehand that a person edited an object | Open |
| Waiting changes cannot be read, corrected or withdrawn | Open |
| No way to merge Interactions or move an Observation: it is created again with a new id | Open |
| No way to attach evidence, so results a tester reports get a lint warning | Open (L3) |

### Trial of L3 (mapping)

Done 2027-01-01. Two new agents, one per application, mapped bookhive (GraphQL) and ledgerline (SOAP and signed REST). Each had one capture and the `wasms mcp` tools, no source code and no generator script. The captures hold ordinary use by every user and the application's smoke test. A second session of ordinary use, recorded after a restart, was held back and imported afterwards without a model. The expected sender and result of each exchange come from its credentials and its answer, and the scoring was written before the agents finished.

**The goal is met, except for four exchanges that no decision can make pass:** two GraphQL batches, and two SOAP requests with a wrong content type. Nothing was skipped. But the importer alone passes the same number, so the checks say little about whether a mapping is right:

| | bookhive: importer | with the agent | ledgerline: importer | with the agent |
| --- | --- | --- | --- | --- |
| Exchanges that pass the checks | 82 of 84 | 82 of 84 | 99 of 101 | 99 of 101 |
| Right sender | 62 of 70 | **70 of 70** | 4 of 94 | 62 of 94 |
| Right result | 71 of 82 | 76 of 82 | 85 of 101 | **101 of 101** |
| Held back: pass | 49 of 49 | 49 of 49 | 54 of 54 | 54 of 54 |
| Held back: right sender | 38 of 44 | **44 of 44** | 1 of 54 | 34 of 54 |
| Held back: right result | 47 of 49 | 46 of 49 | 46 of 54 | **54 of 54** |

This is how the importer reads each exchange with the decisions in the model. Exchanges whose sender or result cannot be told are left out.

- **Decisions carry over.** The next capture was read with them, without a model.
- **SOAP users do not.** All wrong senders in ledgerline are SOAP requests, whose user is named in the WS-Security header. The agent set their States by hand, correctly for all it linked, and the next import put new SOAP requests under Anonymous again.
- **Planted weaknesses:** the agents recorded all 8 of bookhive's that show in the capture, and all 7 of ledgerline's, one of them as a question. The smoke tests exploit them, so this shows reading, not discovery.

**Questions compared with mistakes.** The agents raised ten. Of the six results that differ from the answer key, all in bookhive, four had a question: an API key that is known but told to sign in, read as `denied`. The other two are a matter of wording (`not-found` or `error` instead of `invalid`). Seven of the other nine questions ask what the application is meant to do, which only a person can answer. Two ask about the probes that cannot pass. Both agents replaced questions that code had raised, because the sender already explained the difference.

| Where they struggled | Checked |
| --- | --- |
| A session can be carried by a header, a cookie or the query, but not by the body, so SOAP users cannot be told apart. An Auth Scheme with `body` is accepted and does nothing. | Yes |
| Exchanges cannot be listed. An Observation names its first and latest, so a request by someone else between them stays hidden. One agent applied false dispositions to get at the hashes, and removed them again. | Yes |
| `get_evidence` takes a short hash and never shows the full one, which `propose_changes` needs | In the calls |
| The statuses 405, 409, 415, 418 and 423 are drafted as `allowed` | Yes |
| A GraphQL answer with data and a `FORBIDDEN` field is drafted as `allowed`, and is no open point | Yes |
| Traffic with an API key in its own header is put under Anonymous, and is no open point | Yes |
| A refresh token is kept as a literal when the variable is called `t`, and left out when it is called `refreshToken` | Yes |
| `no-fit` goes by method and path, so one odd request cannot be marked without all others to that address | Yes |
| No signature can say that a header is absent, and `$.data.loans != null` holds when `data` is null | Yes |
| One error refuses the whole changeset: about 40 changes were sent again twice | In the calls |
| One signature per disposition on an Interface | In the calls |

**Fixed since (2027-01-01).** WS-Security users are told apart, a header that looks like an API key is an open point, refusals such as 409 and GraphQL answers with errors beside data are no longer `allowed`, and `list_exchanges` shows every exchange with its full hash. The same captures and the agents' models, scored again with the same key:

| | bookhive: importer | with the agent's model | ledgerline: importer | with the agent's model |
| --- | --- | --- | --- | --- |
| Right sender | 62 of 70 | 70 of 70 | 68 of 94 | **94 of 94** |
| Right result | 77 of 82 | 76 of 82 | 92 of 101 | 101 of 101 |
| Held back: right sender | 38 of 44 | 44 of 44 | 35 of 54 | **54 of 54** |
| Held back: right result | 49 of 49 | 46 of 49 | 48 of 54 | 54 of 54 |

The senders that the importer alone still gets wrong are behind an API key, which it now asks about. No agent has mapped the captures again with the new tools.

**Limits of the trial.** One run per application, with one language model, through a script instead of Claude Code's own MCP connection. The recordings are small, and leave out bookhive's WebSocket. Each agent once wrote a scratch file against its instructions, one of them empty and the other with tool output. Neither read the source or the captures.

**For step 4:** a card on the review board has to show who sent a request and what the answer was taken to mean, because these are what the checks cannot judge. Done 2027-01-01: of the two models from this trial, the board asks a person for 7 of 55 and 4 of 98 documents.

### Trial of the three ways to set up an agent

Done 2027-01-01 for [The-Orchestrator issue 82](https://github.com/ryarmst/The-Orchestrator/issues/82). The results are in [agent-mapping.md](../docs/agent-mapping.md#how-the-three-compare). Ways A and B were set up as that page says, from new clones of both repositories; Node and Chromium were there already.

- **Application:** wasms-targets' shopfront, a fresh copy for each run of A and B. Bookhive has one page that shows one operation, so a run there would test guessing.
- **Answer key:** the 37 operations, and who may use each, were written from the source before the first run. The 20 that the application names were counted after the first results. The key has only the WebSocket messages that a client sends.
- **Left out:** the third run of A, because its language model changed on the way. It found 19 of the 20 and had one wrong result. A was run once more in its place, alone, while the others ran three or six at a time.
- **Kept apart:** the transcripts show no access to the shop's source, the secrets file or the operator token, and no password is in a model.
- **C** started from a recording that the importer then read wrongly in two places. Both are fixed since.

| Where they struggled | Runs |
| --- | --- |
| The page told people to start the client in the work folder, where Claude Code can read `secrets.yaml` and the operator token. Corrected before the runs. | Tested separately |
| A Finding's `evidence` was first sent as `{"ref": "sha256:…"}` or with a short hash, and the whole changeset was refused. `describe_type` only points at `evidence-ref.json`, and its example has no evidence. | 6 of 7 (A and B) |
| The constructor's `analyze` says that everything is in `client.json`. The agent cannot read it, so pages have no `client` block from it. | All 3 of B, 1 of A |
| A 403 for a missing CSRF token was recorded as `denied`, though the same user may send the request | 2 of B, 2 of A |
| A page that answers 401 in JSON when signed out becomes a second Interaction beside the page. Six runs merged them by hand, and one of these saw it come back with the next `map_traffic`. | 7 of 7 |
| A WebSocket answer with an error is checked against the handshake, and then contradicts its own evidence | 1 of B, 1 of A |
| The question that a mapping decision can carry was never used. Questions were only in the report. | All |

### Decisions for Ryan

Cases in which a model gets past what the review rule or `wasms verify` is for. All were reproduced.

**Decided 2026-12-31 and built** (ADR 0026 and ADR 0030 amended):

- **1. Method and path.** An Interaction can be unverified while its Observations are verified. A model could change `GET` to `DELETE` under them. Now held.
- **2. After an acceptance.** A verified fact that a person let a model change was open to the model's next change. It now counts as that person's.
- **5. Corroboration.** An endpoint a model invented with two source names was marked verified. A model can no longer add to `corroboratedBy`, and sources it names do not count.
- **6. Real sources, changed fact.** Traffic and a specification both recorded `GET /orders`, and a model changed the method before anyone ran `wasms verify`, which then marked the model's version verified. Only sources that recorded the fact after such a change count now.
- **3. `wasms store revert`** ([issue 18](https://github.com/ryarmst/Web-Application-Surface-Area-Specification/issues/18), decided and built 2027-01-01). A person undid a model's change on the command line, and the model could make it again. It now counts as the person's edit, as a revert in the explorer does.

**Open:**

- **4. Folder edits** ([issue 19](https://github.com/ryarmst/Web-Application-Surface-Area-Specification/issues/19)). A file edited by hand and brought in with `wasms store import --update` does not count as written by a person, because an import does not say who wrote what. *Recommended:* leave it, as documented.
- **7. Evidence a model maps.** Settled in the L3 design and built ([ADR 0031](../docs/decisions/0031-mapping-decisions.md)). An Observation with origin `observed` is not verified by the exchange it was recorded from. A model that calls the same Observation `inferred` gets it verified by that exchange.

## Decisions

Accepted by Ryan 2026-12-22.

1. **Review rule:** hold only changes to verified facts and facts a person wrote.
2. **Exploration loop:** left to the orchestrator, with an ordinary agent driving it until then.
3. **New protocols:** an agent adds one when it passes the checks, without review. Object types stay a spec change that Ryan merges.
