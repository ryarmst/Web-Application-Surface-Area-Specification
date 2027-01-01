# L3 design: mapping traffic

Status: accepted by Ryan (2026-12-31). Steps 1 and 2 of the [build order](#build-order) are built, and step 3, the [trial](m6-plan.md#trial-of-l3-mapping), is done. It fills in the L3 phase of [m6-plan.md](m6-plan.md#mapping-traffic-the-model-decides-code-applies-and-checks), which holds the reasons for the approach.

**Goal.** Given only the bookhive (GraphQL) and ledgerline (SOAP) captures, an agent maps both with no generator script, and every exchange passes the four error checks.

## What the importer does today

Measured on small GraphQL and SOAP captures written for this test, and on the shopfront fixture. Bookhive and ledgerline were not available.

| Capture | Result |
| --- | --- |
| GraphQL: 4 requests, 3 operations | One `rest` Interaction. A `200` with a `FORBIDDEN` error is recorded as `allowed`. Two of the four exchanges are linked from no Observation. |
| SOAP: 3 requests, 2 operations | One `rest` Interaction. Nothing in the body is modelled, so the rendered request has no body. |
| Shopfront (REST): 59 requests | 32 Interactions. For 49 of the 53 Observations, rendering gives back the first captured request. Of the other four, two leave out the password, one is a file upload, and one differs only in how `!` is encoded. |

Two results make the design simpler:

- Running the importer again over the stored exchanges changes nothing in the shopfront model. "Rebuild from evidence" is therefore the current importer plus decisions, not a second engine. There is one exception, State names from a recording (decision 7).
- The GraphQL and SOAP renderers exist. The example mutation in `examples/graphql-api` renders back to its captured request.

## How it works

1. **`ingest_capture`** takes a file name. It stores the exchanges, runs the importer, and returns groups and open points.
2. **The agent** reads a few exchanges with `get_evidence` and sends decisions.
3. **`map_traffic`** applies the decisions to every stored exchange in one step and returns the check results. `dryRun` writes nothing.
4. The agent repeats 2 and 3 until there are no errors, then uses `propose_changes` for names, descriptions, Roles and Entities.

### The importer, with or without a model

It learns to recognise three protocols, which also improves `wasms import`:

| Traffic | Becomes |
| --- | --- |
| GraphQL, by POST or GET | A `graphql` Interaction per operation, with its variables and inline arguments |
| SOAP 1.1 and 1.2 | A `soap` Interaction per operation, with its body and header elements |
| JSON-RPC 2.0 | A `rest` Interaction per method, with a `discriminator` on `/method` |

A GraphQL error with the code `FORBIDDEN` or `UNAUTHENTICATED` is drafted as `denied` or `unauthenticated`. Other GraphQL errors without data, and SOAP Faults, are drafted as `error`.

An application imported earlier has one collapsed `rest` Interaction. It is replaced if nobody has worked on it, as the importer already does for path words. Otherwise it stays, and check 2 reports it.

### `ingest_capture`

- Available only with `wasms mcp --write --captures <folder>`. It accepts a file inside that folder and nothing else, including through links.
- It writes with source `import`, because code alone reads the file.

```text
Stored 212 exchanges from bookhive.har. Drafted 14 Interactions, 3 States.
Groups
  g1  graphql /graphql  query Book        31 requests  200     samples 5afb80…, 753941…
  g2  graphql /graphql  mutation AddBook   6 requests  200     samples 9c01d2…
Open points
  Session s3 (cookie sid, 18 requests) belongs to no State.
  g1: 4 answers have data null and an error without a known code. Drafted as error.
```

### `map_traffic`

There are six kinds of decision. Each is small, and applies to all matching exchanges:

| Decision | Example |
| --- | --- |
| `operation` | On `POST /rpc`, the JSON field `/action` says which operation it is |
| `template` | `/b/dune` and `/b/emma` are `/b/{slug}` |
| `session` | The cookie `sid` carries the session, and session s3 is Bob |
| `disposition` | On g1, `$.errors[0].message == 'Not yours'` means `denied` |
| `skip` | `POST /telemetry` is not part of the application |
| `no-fit` | `/live` sends binary frames over HTTP. The closest protocol is `rest`, but the operation is inside the frame. |

A decision that would change a verified fact, or one a person wrote, waits in Changes as a whole. The other decisions in the call are applied, and the answer says which are waiting.

A rebuild never removes a parameter or an Observation because its exchange is gone. `wasms evidence purge` deletes exchanges that nothing links to (in a test, four of six), so a rebuild after a purge sees less traffic.

### What the agent flags

Code can read what a request says, such as the name of a GraphQL operation. What the request means is a judgement, by a person or a model, and the checks can show that a judgement is wrong but never that it is right. So an agent says where its judgement is weak:

| Flag | How it is given | Where it goes |
| --- | --- | --- |
| **Unsure.** Two readings are possible. | A `question` on any decision: "Is 404 here 'not yours' or 'does not exist'?" | On the fact itself, as its review status |
| **No existing type fits.** | The `no-fit` decision, with the closest protocol and what does not fit | Beside the `skip` decisions. The exchanges stay unresolved in check 2, so the mapping does not pass. L5 starts from these. |
| **Odd behaviour** of the application | A Finding with `kind: "behavior"`, through `propose_changes` | Findings, as today |

- Code raises questions too, because a model can be wrong without being unsure. One example is the same request by the same State with two different results.
- Questions appear in the check results, and on the review board below.

### Review by a person

`verified` says that evidence matched a fact. It does not say that a person has looked at it, and a mapping can match every exchange and still be misnamed or split wrongly. So a fact also has a review status, in one optional field, `provenance.review`:

| `state` | Set by | Meaning |
| --- | --- | --- |
| (absent) | | Nobody has reviewed it |
| `question` | Anyone, usually an agent | The `note` asks a person something |
| `rework` | A person | The `note` tells an agent what to change |
| `accepted` | A person | Correct as it is |

- **Accepting protects a fact.** It counts as the person's own, so the review rule holds a model's changes to it.
- **An acceptance covers what the person saw.** If an import or a scan later changes what the fact says, the status is cleared. Naming another exchange as evidence does not clear it.
- **An agent answers `rework`** by changing the fact. That clears the status, so the fact is unreviewed again, or it asks a question back.
- **Nothing waits for a review.** Unreviewed facts are used like any other, as decided on 2026-12-22.
- Earlier notes and who said what are in the history of changesets, not in the field.

**The review board** is a tab in the explorer beside Changes. Changes lists what is not in the model yet; the board lists what is in it and no person has looked at. It has one card per document. An Interaction's Observations are on its card, so that accepting 30 Interactions does not take 80 clicks.

- **What it asks for.** It opens on the facts that need a person: questions first, then `no-fit` traffic and failed checks, then facts whose source gave a confidence below 0.5, which is what a model gets when it gives none. Every other unreviewed fact is one click away, because nobody should have to confirm each thing that an import or a scan wrote ([decided 2027-01-01](https://github.com/ryarmst/The-Orchestrator/issues/111)). A behaviour is never asked for because of its confidence alone: there can be hundreds.
- **Card:** what identifies the object (for an Interaction: method, path or operation, parameters, and results by State), its source, and the requests and responses it came from. Each result says who sent the request and what the answer was taken to mean, because no check can judge these. An Interface shows one exchange for each of its Interactions.
- **Buttons:** *Accept*, *Edit* (the existing form, in the card, with *Accept* below it), and *Comment* (sets `rework`) for the card or for one result. Several cards can be accepted at once.
- **Accepting** also settles the questions and failed checks on the card. It leaves a comment where it is, which the person can withdraw.
- **An answer to a question** is a comment that repeats the question, because the note is all that the agent sees.
- A model finds its comments with `find`, by review status.

### Checks

They run over the exchanges that came from a capture. Requests a scanner or a person recorded can be malformed on purpose, so they are left out. `map_traffic`, `check` and `wasms import` all report the same results.

| | Check | How |
| --- | --- | --- |
| Error | 1. Schemas and lint | As today; lint errors only |
| Error | 2. One Interaction per exchange | Match by path and signature. None is a gap, two is an overlap. |
| Error | 3. Everything in the request is modelled | Each parameter, body field and non-browser header has a parameter whose Shape its value fits |
| Error | 4. The request can be rebuilt | Read the values out of the exchange through the model, render, and compare |
| Warning | 5. Signatures | Matches its own exchanges, and none with another disposition |
| Warning | 6. Over-merged | One Interaction holds requests with unrelated bodies |
| Warning | 7. Over-split | Interactions differ only in a value that looks like an identifier |

Each problem names the exchange, the Interaction and the part that differs. A body cut at 256 KiB cannot be compared, and is reported as not checked, never as passed.

The renderer needs two fixes for check 4. It sends the GraphQL document unchanged, so an inline argument such as `book(id: 7)` cannot take another value. It puts all SOAP elements in the operation's namespace, which some services do not.

## Decisions for Ryan

Ryan accepted the recommendations on 2026-12-31, and asked for the flags and the review status above.

**1. Where do mapping decisions live?** They must survive, so that the next capture is mapped the same way.
*Recommended:* in the model where it has a place for them (a path template, an Auth Scheme, an Interface's default signatures). The rest go under the `x-wasms-import` extension the importer already uses. Nothing new to learn, and they are exported, reviewed and reverted with everything else.
*Instead:* a new "mapping" document type is easier to list in one place, but is one more concept and a spec change.

**2. What may verify a fact that a model mapped?** (Decision 7 of the L2 review.) Today a model can label an Observation `inferred`, link the exchange it came from, and `wasms verify` accepts that exchange as proof. With the shopfront Observations labelled that way, it verified all 53.
*Recommended:* an exchange that a model linked never verifies the Observation. One linked later by a scan, an import or a person does. `map_traffic` writes as `llm`, so this and the review rule both apply.

**3. What counts as "gives back the captured request"?**
*Recommended:* the same meaning, not the same bytes. JSON is compared by value, XML by element name, namespace and text, and query strings without regard to order; browser headers are ignored. The importer leaves passwords, tokens and file contents out of the model, so check 4 fills those in from the capture and says how many.
*Instead:* comparing bytes would fail on key order and XML prefixes.

**4. May an agent skip requests?** Without `skip`, telemetry and third-party calls fail check 2 for ever. With it, an agent could pass by skipping whatever it finds hard.
*Recommended:* allow it with a reason, and list every skip above the check results. The bookhive and ledgerline trial counts only with no skips of application traffic.

**5. Drop the eighth check?** The plan has one for exchanges held back from the agent. `map_traffic` already checks every exchange, so an agent would see failures on held-back ones too and could fit those as well.
*Recommended:* drop it. In the trial, hold back part of each capture, import it afterwards without a model, and count what fails.

**6. May `ingest_capture` create the application?** The plan puts creating an application in L4, but this goal starts from captures alone.
*Recommended:* yes, for this tool only.

**7. Store the State name a recording gives an exchange?** A `.context.jsonl` file beside a HAR says which State sent each request. The name is not stored, so a rebuild guesses from the session and repeats Observations under other States: 2 extra when five shopfront requests were named, 9 extra when all were.
*Recommended:* one optional field on the Exchange. It is a small schema change, and does not alter the hash, which covers only the request and response.

**8. Where is an agent's question stored?** In `provenance.review`, together with a person's answer. `provenance.notes` exists, but it also holds other remarks, so open questions could not be listed or cleared reliably.

## Not in L3

- Batched GraphQL (several operations in one request), subscriptions, and SOAP attachments. They are reported as errors, not mapped wrongly. If bookhive or ledgerline uses one, I will come back to you.
- XML and plain-text bodies outside SOAP. Check 3 reports them.
- `gaps`, `record_gap` and discovery (L4), protocol definitions (L5), the Burp extension (M8).

WASMS still sends no traffic, and captures are stored as captured.

## Build order

One branch and pull request each:

1. Recognition in the importer, the renderer fixes, and the checks. Useful without a model.
2. `ingest_capture`, `map_traffic`, the flags with `provenance.review`, State names on exchanges, and decision 2 in `wasms verify`, with an ADR.
3. The trial on bookhive and ledgerline, with the results in m6-plan.md. It also compares the flags with the actual mistakes: which mistakes had a question, and which questions were worth asking.
4. The review board in the explorer. Done 2027-01-01, after the trial, which showed what a person needs on a card.

The first adds the `graphql` package to `@wasms/core`, to parse operations properly. The code that reads requests is there, because the importer and the checks both need it. The checks are in `@wasms/materialize`, beside the renderer that check 4 uses, and their rules are `WASMS-M002` to `WASMS-M007`.

Building step 1 showed two limits that the design did not list: users who sign in with WS-Security in a SOAP header were not told apart (fixed after the trial), and two requests with one GraphQL operation name but different fields share one document (a warning).

Building step 2 changed these details:

- `ingest_capture` lists Interactions by name and id instead of groups `g1`, `g2`, because decisions name Interactions.
- Sessions are named by the start of their hash (`5afb80c1`) instead of `s3`, so a name stays the same in the next call.
- `template` has `except`, for words such as `new` that are routes of their own.
- There is no `--write` flag: `wasms mcp` writes unless `--read-only` is given.
- Decisions that wait are queued one by one, after the others are applied.
- Code raises a question when one State gets through with a request and is refused with the same one.

## Needed from Ryan

Nothing for step 3: its captures were recorded from the two applications ([issue 17](https://github.com/ryarmst/Web-Application-Surface-Area-Specification/issues/17)).
