# Reconciling Gemini's review with the 0.6 plan

Reviewer: Claude (Opus 5.5), 2026-12-17. Source files: `gemini/overview.md`, `gemini/plan-0.6-critique.md` and `gemini/recommendations-for-0.6.md`, kept outside the repository. All outcomes below are already folded into [plan-0.6.md](../plan-0.6.md).

**Timing caveat.** Gemini reviewed the plan *before* Ryan answered the ten open questions on 2026-12-17, so it treats Q1–Q10 as unresolved. Where its answers differ from Ryan's, Ryan's answer stands unless he revised it below.

## Overall assessment

Gemini's main critique is right: every finding in the first review was answered by *adding* something, and nothing was consolidated. Its best contributions are subtractions or sharpenings:

- collapsing Variables into Input value sources (R1)
- inline-by-default Shapes (R3)
- structure-only schemas with tiered lint (R7)
- typed ULID prefixes (R6)
- separating `response` from `outputs` (R10)

It also caught real gaps in my own review:

- REST signatures break on bodyless requests and RPC-over-HTTP (R11)
- child→parent refs lose the authz matrix's per-Interface columns (R9)
- the editor has no way to group by feature area or track mapping progress (R8)

Where it argued for deferral (Context, bot traits, the vertical slice), Ryan chose middle grounds or kept his plan.

## Recommendation-by-recommendation outcome

| Gemini | Topic | Claude's view | Outcome |
| --- | --- | --- | --- |
| §1 | Decisions to keep | Agree | No change |
| R1 | Input value sources, Variables only for reuse | Agree: removes one of four layers per parameter and fits the single-expression decision | **Adopted** |
| R2 | Defer Context; Principal/State scaffolding | Partly. The merge risk is real only if Contexts carry request inputs | **Revised:** Contexts kept, but labels only (no request inputs) in 0.6. The UI scaffolding idea (creating a Principal scaffolds its default State) is worth keeping for the editor. |
| R3 | Inline-by-default Shapes | Agree. Data flow still works because the shared keys stay standalone | **Adopted** |
| R4 | Flat `appliesTo` selectors; defer bot traits | Selectors are a better *syntax* for Ryan's stacking semantics, and they handle path-glob rules | **Revised:** selectors + stacking + explicit exemptions; bot traits recorded descriptively, how to satisfy them deferred |
| R5 | Audit in store, compact epistemic provenance | Agree, with one condition: automatic verification needs `verified` and `confidence` to be required | **Revised:** `origin` + `verified` + `confidence` required on top-level documents; audit in the store |
| R6 | Type-prefixed ULIDs | Agree: free wrong-type detection in plain JSON Schema | **Adopted** |
| R7 | Structure-only schemas, tiered lint | Agree: required to land raw imports and drafts without filler text | **Adopted**; replaces "descriptions required on top-level documents" |
| R8 | `group`/`tags`/`reviewStatus` | Agree. `metadata.tags` already exists; `group` and `reviewStatus` are new | **Adopted** |
| R9 | `applicableStateRefs` on Interface | Agree: a real side effect of F6 that my review missed | **Adopted** |
| R10 | `response` vs `outputs` vs field access | Agree. Same idea as Ryan's `propertyAccess`, cleaner split | **Adopted**; renamed to `fieldAccess` |
| R11 | Signature normalisation and discriminator | Agree: a real gap in F4 | **Adopted** |
| R12 | Minimal `computed` catalog + custom hook | Same as Ryan's Q9 answer | Already decided (Gemini names the hook `custom:`, the plan uses `x-`) |
| R13 | `kind: behavior | vulnerability` on Finding | Agree | **Adopted** |
| R14 | Batch changeset triage | Written before Ryan made review optional (Q5) | **Not adopted as a requirement.** Worth reusing when the optional review queue is built: batches per import/run, rule-based bulk actions. |
| §4 | Vertical-slice roadmap | I lean towards Gemini here: real imports surface schema friction that hand-written examples hide | **Not adopted:** Ryan kept spec-first ordering |

## Gemini's open-question answers vs. Ryan's decisions

| Q | Gemini | Ryan | Note |
| --- | --- | --- | --- |
| Q1 | `sessionCarrier` on AuthScheme; hashed values | `sessionIdentifiers` on AuthScheme | Agree. **Hashing adopted.** |
| Q2 | Flat selectors | Stack + exemptions | Merged (see R4) |
| Q3 | Defer Context | contextRefs | Merged: labels-only Context |
| Q4 | `fieldAccess` | `propertyAccess` | Same idea; renamed |
| Q5 | Batch human review | Provenance + automatic verification, review optional | Ryan's answer stands |
| Q6 | SQLite metadata + compressed blobs + purge | Blobs by hash + selective retention | Compatible. Ryan's retention rules go further. Compression is a free implementation detail. |
| Q7 | Typed ULIDs, no slug aliases | ULIDs only, no aliases | Agree; prefixes adopted |
| Q8 | Out of 0.6, belongs to orchestrator | Decide with orchestrator | Agree |
| Q9 | Fixed catalog + `custom:` hook | Fixed set + `x-` extensions | Agree |
| Q10 | "Deployed" = first real engagement | 1.0 = deployed | Ryan's answer stands. In practice, **cut 1.0 before the first engagement whose data must survive upgrades**, which reconciles the two. |

## Things Gemini missed or got slightly wrong

- **Lossless interchange vs. audit-in-store.** If audit history lives only in SQLite, JSON export is no longer lossless. *Resolved 2026-12-17: history is never exported; exports are lossless for current state only.*
- **Slug-prefixed filenames** (`get-profile--int_01J….json`, from Gemini's guardrails) rename the file whenever the slug changes, which adds git churn. Acceptable, but decide deliberately. ULID-only filenames grouped in type folders are the alternative. *Resolved 2026-12-17: type folders + id-only filenames, with a generated id → name index; Gemini's slug-prefixed names not adopted.*
- **Dropping `Observation.when`.** R1 makes `roleRelative` carry ownership, so `when.ownership` becomes redundant. Gemini doesn't say what happens to `when`; the plan now proposes dropping or reducing it.
- **Typed prefixes and the generated dispatcher.** The id-prefix patterns and the Kind dispatcher should be generated from one registry of object types, so a new type can't drift between them.
- **Shape-explosion figures** (16 standalone Shapes for 5 endpoints) are accurate for the example. But the example deliberately shows standalone Shapes. A real import following R3 would produce far fewer.

## Where both reviews agree (high-confidence items)

HAR evidence, response signatures, `establishedBy`, versioned `$schema`, child→parent refs, the SQLite store with JSON interchange, the generated Kind dispatcher, one expression grammar with a `literal` field, registries with lint warnings, scanner safety and excludes, testing outside the spec, the thin TS core, offline Burp import first, the MCP server, and growing the explorer into the editor.
