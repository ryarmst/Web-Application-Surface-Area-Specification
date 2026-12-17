# Lint rules

JSON Schemas check the **structure** of each document. The linter checks the **graph**: references between documents, consistency, and how complete the model is. Together they are the WASMS contract ([ADR 0012](decisions/0012-schema-validity-and-lint-tiers.md)); `@wasms/core` is the reference implementation.

```bash
wasms lint examples/simple-spa --level mapped
```

## Readiness levels

| Level | Meaning | Fails `wasms lint` |
| --- | --- | --- |
| `error` | The graph is broken: something is wrong or contradictory. | Yes |
| `mapped` | The graph is usable but incomplete for people reading or reviewing it. | No |
| `scan-ready` | What automated testing still needs before it can run against this part of the model. | No |

`--level` sets the highest level reported. Drafts and raw imports are expected to have `mapped` and `scan-ready` findings.

## Rules

Rule ids are stable: a rule may be retired, but its id is never reused.

### Errors

| Id | Rule | Details |
| --- | --- | --- |
| WASMS-L001 | Document fails its JSON Schema | Includes a `$schema` URL that does not match the id prefix, and files that cannot be parsed. |
| WASMS-L002 | Reference does not resolve | Any string shaped like a WASMS id (outside the document's own `id`) must name a document or Observation in the graph. Schema patterns already guarantee the type. |
| WASMS-L003 | Duplicate identifier | Two documents, or two Observations, share an id. |
| WASMS-L004 | Interaction protocol differs from its Interface | `Interaction.protocol` must equal its Interface's `protocol`. |
| WASMS-L005 | Two Interactions on one Interface share a signature | See [protocols.md](protocols.md#interaction-identity). Merge them, or add a `discriminator`. |
| WASMS-L006 | Path tokens and path parameters differ | For `rest` and `document`, every `{token}` in `path` needs a parameter with `in: path` and the same name, and the reverse. |
| WASMS-L007 | Input names an unknown parameter | `Input.parameter` must name a parameter (or GraphQL variable/header, or SOAP parameter) of the Interaction. |
| WASMS-L008 | Input Shape conflicts with its parameter's Shape | If both the Input and its parameter give a `shapeRef`, they must be the same. |
| WASMS-L009 | Undeclared Observation Variable | `Input.variable` and `$vars.<name>` must name a Variable declared on the same Observation. |
| WASMS-L010 | Invalid runtime expression | Unknown root, bad path segment, unclosed `{$`, or an unescaped `}`. See [expressions.md](expressions.md). |
| WASMS-L011 | Literal value recorded for a secret Shape | An Input whose Shape (own or parameter's) has `tracking: secret` must not use `literal`; use `$secrets.<handle>`, `$session…` or `external`. |
| WASMS-L012 | Workflow step problem | Duplicate `stepId` (steps and teardown together), or a `goto` action to an unknown step. |
| WASMS-L013 | `$session` used without a matching `establishedBy` output | A State's request inputs may use `$session.<name>` only when the State's `establishedBy` Workflow declares output `<name>`. |
| WASMS-L014 | More than one Application in the graph | A graph describes exactly one Application. |
| WASMS-L015 | Observation reference does not belong to the step's Interaction | A Workflow step's `observationRef` must be an Observation of its `interactionRef`. |
| WASMS-L016 | `$steps` reference to an unknown step or output | `$steps.<id>.outputs.<name>` must name a step of the same Workflow and one of its outputs: the step's own `outputs`, or the outputs of its `observationRef`. |

### Mapped

| Id | Rule | Details |
| --- | --- | --- |
| WASMS-L101 | Missing description | Any top-level document without `description`. |
| WASMS-L102 | Term not in registry | A vocabulary field (`semantic`, `standardFlow`, Finding `code`, credential `type`, Context `dimension`, client-trait and sink `type`, technology names, computed `fn`, encodings) uses a term that is not in `registry/`. `x-` terms are never reported. When an alias matches, the registered term is suggested. |
| WASMS-L103 | Inferred assertion not verified | `provenance.origin` is `inferred` and `verified` is false. |
| WASMS-L104 | State Roles differ from its Principal's Roles | |
| WASMS-L105 | Standalone Shape is never used | No `shapeRef` points at it. |
| WASMS-L106 | Observation has no disposition | |
| WASMS-L107 | Shape is still opaque | `kind: opaque` marks a value whose structure is not yet known. |
| WASMS-L108 | Interface has no Interactions | |

### Scan-ready

| Id | Rule | Details |
| --- | --- | --- |
| WASMS-L201 | Interaction has no Observations | Nothing records how it behaves under any State. |
| WASMS-L202 | No signature identifies a denied response | A `denied` Observation has no `response.signature`, and its Interface has no default `denied` signature, so a scanner cannot tell denied from allowed. |
| WASMS-L203 | State with a Principal has no way to authenticate | Neither `establishedBy` nor request inputs. |
| WASMS-L204 | State-changing method without a safety level | A non-GET/HEAD/OPTIONS Interaction has no `safety`. |
| WASMS-L205 | Applicable State never observed | A State the Interface applies to (`applicableStateRefs`, default all States) has no Observation on any of the Interface's Interactions. `wasms matrix` shows the gaps per Interaction. |
| WASMS-L206 | Observed assertion without evidence | `provenance.origin` is `observed` but `provenance.evidence` is empty (Interactions are exempt: their Observations carry evidence). |
| WASMS-L207 | Target Scope has no baseUrl | A scanner cannot build request URLs. |

## Adding a rule

1. Pick the next free id in the level's range (`L0nn` error, `L1nn` mapped, `L2nn` scan-ready).
2. Add it to this page and to `LINT_RULES` in `packages/core/src/lint.ts`; a test fails if the two disagree.
3. Add a test that makes the rule fire.
