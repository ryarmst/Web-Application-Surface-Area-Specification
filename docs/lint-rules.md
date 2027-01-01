# Lint Rules Reference

JSON Schemas validate the **structure** of each document; the linter validates the **graph** (cross-document references, protocol consistency, and readiness). Together, the schemas and these rules form the WASMS 0.6 contract ([ADR 0012](decisions/0012-schema-validity-and-lint-tiers.md)), with `@wasms/core` as the reference implementation.

```bash
npx wasms lint examples/simple-spa --level mapped
npx wasms lint examples/simple-spa --level scan-ready --json
npx wasms lint my-model --secrets secret-values.txt   # also report known secret values (WASMS-L019)
```

---

## Readiness Levels

Use `--level` to control how strict the report is. Drafts and fresh proxy imports are expected to have `mapped` and `scan-ready` items—focus on fixing `error` findings first.

| Level | Meaning | CLI exit code |
| --- | --- | --- |
| `error` | The graph is broken or contradictory. | `1` (fails) |
| `mapped` | Structurally valid, but missing context for human reviewers. | `0` (passes) |
| `scan-ready` | Missing details an automated scanner needs before running safely. | `0` (passes) |

Rule IDs are permanent: a rule may be retired in a future version, but its ID is never reused.

---

## Error Rules (`WASMS-L001` – `WASMS-L024`)

| Id | Rule | Details |
| --- | --- | --- |
| WASMS-L001 | Document fails its JSON Schema | Document violates its schema, has a `$schema` URL that disagrees with its ID prefix, or cannot be parsed as JSON. |
| WASMS-L002 | Reference does not resolve | Any WASMS ID referenced inside a document (other than its own `id`) must point to an existing document or Observation in the graph. Recorded data (`literal`, `examples`, `attributes`, `extensions`, and `x-` properties) is never inspected by this or any other rule. When evidence hashes are loaded (as in `wasms lint`), `sha256:…` evidence references must also exist in `evidence/`. Schema patterns already enforce the target type. |
| WASMS-L003 | Duplicate identifier | Two top-level documents, or two Observations, share the same ID. |
| WASMS-L004 | Interaction protocol differs from its Interface | `Interaction.protocol` must match the owning Interface's `protocol`. |
| WASMS-L005 | Two Interactions on one Interface share a signature | Both Interactions produce the same canonical signature ([Protocols](protocols.md#interaction-identity-deduplication-signatures)). Merge them, or add a `discriminator`. |
| WASMS-L006 | Path tokens and path parameters differ | For `rest` and `document`, every `{token}` in `representation.path` must have a matching `in: "path"` parameter, and vice versa. |
| WASMS-L007 | Input or Technology names an unknown parameter | `Input.parameter` must match a declared parameter on the Interaction. `registry/protocols.json` names the lists that hold them: `parameters`, and for GraphQL `variables`, `arguments` and `headers`. A custom protocol keeps them in `representation.parameters`. So must each entry of a Technology's `appliesTo.parameters`. |
| WASMS-L008 | Input Shape conflicts with its parameter's Shape | When both an Input and its representation parameter declare a standalone `shapeRef`, they must reference the same Shape. |
| WASMS-L009 | Undeclared Observation Variable | `Input.variable` or `$vars.<name>` references a Variable not declared in that Observation's `variables` array. A parameter's `default` has no Observation, so `$vars` in it is always reported. |
| WASMS-L010 | Invalid runtime expression | Expression has an unknown root, invalid path segment, invalid JSON Pointer, unclosed `{$`, or unmatched `}` ([Expressions](expressions.md)). |
| WASMS-L011 | Literal value recorded for a secret Shape | An Input whose Shape (its own or its parameter's, referenced or inline) has `tracking: "secret"` must not use `literal`; use `$secrets.<handle>`, `$session.…`, or `external` instead. The same holds for the literal `default` of a parameter with such a Shape. In a State's request inputs, a literal is also reported when its name is one of the Auth Scheme's `sessionIdentifiers` or looks like a credential (`Authorization`, `Cookie`, `token`, `api-key`, `session`…; for path-like names only the last segment counts). |
| WASMS-L012 | Workflow step problem | Duplicate `stepId` across a Workflow's `steps` and `teardown`, or a `goto` action targeting a `stepId` that does not exist. |
| WASMS-L013 | `$session` used without a matching `establishedBy` output | A State's request inputs may use `$session.<name>` only when its `establishedBy` Workflow declares `<name>` in `outputs`. |
| WASMS-L014 | More than one Application in the graph | A WASMS graph describes exactly one Application document (`app_…`). |
| WASMS-L015 | Observation reference does not belong to the named Interaction | An `observationRef` must belong to the Interaction named beside it: `step.interactionRef` in a Workflow step, or `sessionCheck.interactionRef` on an Auth Scheme. |
| WASMS-L016 | `$steps` reference to an unknown step or output | `$steps.<stepId>.outputs.<name>` must reference a step in the same Workflow and an output declared either in that step's `outputs` or in its `observationRef`'s `outputs`; a computation step provides only `value`. Checked in bindings and computations (their arguments), outputs, and Criteria. |
| WASMS-L017 | `$steps` used outside a Workflow | `$steps.…` expressions belong in Workflows (such as step `bindings` and `outputs`), not inside standalone Interactions or States. |
| WASMS-L018 | Invalid Criterion | A Criterion's `condition` does not parse for its `type`, uses a construct outside the portable subset (such as regex lookaround or a non-singular JSONPath query), or a `regex`, `jsonpath` or `xpath` Criterion has no `context`. See [Criteria](criteria.md). |
| WASMS-L019 | Secret value written into the graph | A string outside a recorded `response` contains a known secret value (passed with `wasms lint --secrets <file>`, one value per line) or a well-known credential format such as a JSON Web Token, private key, AWS access key id or `whsec_` webhook secret. This covers descriptions and other free text, which `WASMS-L011` does not check. Refer to the secret with `$secrets.<handle>`; a handle name is never reported. |
| WASMS-L020 | Computation step reads a request, response or session | A [computation step](workflows.md#computation-steps) has no exchange and no State, so its arguments and Criteria can read only `$inputs`, `$steps`, `$workflows` and `$secrets`. |
| WASMS-L021 | Custom protocol signature names a missing member | On an Interaction with an `x-` protocol, `representation.signature` must be a list of names, each a different member of the same representation ([Custom Protocols](protocols.md#custom-protocols-x-)). A name that is absent, named twice or `signature` itself is reported, and so is an empty list or a value that is not a list. |
| WASMS-L022 | Parameter default conflicts with its Shape | A parameter's `default.literal` does not fit the parameter's Shape: the Kind, a limit, the pattern, the enum values or the outer encoding, and for JSON objects and arrays the members the Shape names ([Materialization](materialization.md#requests-from-defaults)). Other default sources have no value to check before run time. |
| WASMS-L023 | Outbound Interaction is linked the wrong way | `triggeredBy` is set on an Interaction that is not `direction: "outbound"`, or names an Interaction that is outbound itself. An outcome's `outboundRef` names an Interaction that is not outbound. Or one Interface has both inbound and outbound Interactions: outbound ones belong on an Interface of the receiving side ([Protocols](protocols.md#direction-requests-the-application-sends)). |
| WASMS-L024 | Transport is not one the protocol allows | `Interface.transport` must be one of the `transports` of the protocol's entry in `registry/protocols.json`, for example `http` or `websocket` for `graphql`. An Interface with an `x-` protocol may name any transport. |

---

## Mapped Rules (`WASMS-L101` – `WASMS-L110`)

| Id | Rule | Details |
| --- | --- | --- |
| WASMS-L101 | Missing description | A top-level document has no `description`. |
| WASMS-L102 | Term not in registry | A vocabulary field (`semantic`, `standardFlow`, Finding `code`, Control `type`, AuthScheme `type`, credential `type`, Context `dimension`, client-trait/sink `type`, Technology `product` and `category`, computed `fn`, or `encodings`) uses an unregistered term. Terms prefixed with `x-` are never reported; matching aliases suggest the canonical term. |
| WASMS-L103 | Inferred assertion not verified | `provenance.origin` is `"inferred"` and `verified` is `false` (for example, an LLM suggestion awaiting confirmation), on a document, on an Observation that gives its own `provenance`, or on a rule of `intendedAccess` that gives one. |
| WASMS-L104 | State Roles differ from its Principal's Roles | A State's `roleRefs` do not match the `roleRefs` declared on its referenced Principal. |
| WASMS-L105 | Standalone Shape is never used | A standalone Shape document (`shp_…`) has no `shapeRef` pointing to it anywhere in the graph. Consider inlining or removing it. |
| WASMS-L106 | Observation has no disposition | An Observation omits `disposition`, so it shows as `?` in the authorization matrix. |
| WASMS-L107 | Shape is still opaque | A Shape uses `kind: "opaque"`, marking a value whose structure has not been analyzed yet. |
| WASMS-L108 | Interface has no Interactions | An Interface exists in the graph with zero Interactions pointing to it via `interfaceRef`. |
| WASMS-L109 | Intended-access rules contradict each other | Two rules in an Interaction's `intendedAccess` have the same `who`, and one says `allowed` and the other `denied`, or both say `allowed` with different `objects` ([Roles & Principals](roles-and-principals.md#intended-access)). |
| WASMS-L110 | Operation contradicts the safety level | An Interaction's `operation.action` is `read` or `search` while `safety` is `destructive`, or it is `create`, `update`, `delete`, `state-change` or `side-effect` while `safety` is `safe` ([Protocols](protocols.md#operation)). |

---

## Scan-Ready Rules (`WASMS-L201` – `WASMS-L213`)

| Id | Rule | Details |
| --- | --- | --- |
| WASMS-L201 | Interaction has no Observations | No behavioral variants have been recorded for this Interaction under any State yet. |
| WASMS-L202 | No signature identifies a denied or unauthenticated response | A `denied` Observation has no `response.signature` and its Interface has no `defaultSignatures.denied`, so a scanner cannot tell denied from allowed on replay. An `unauthenticated` Observation needs a `response.signature`, `defaultSignatures.unauthenticated` on its Interface, `session.loggedOutSignature` on its State, or `unauthenticatedSignature` on the Auth Scheme. |
| WASMS-L203 | State with a Principal has no way to authenticate | A State names a `principalRef` but has neither an `establishedBy` Workflow nor `request.inputs` carrying credentials. |
| WASMS-L204 | State-changing method without a safety level | A non-`GET`/`HEAD`/`OPTIONS` Interaction omits `safety`, leaving scanners unsure whether replay is safe or destructive. An outbound Interaction is never sent and is left out. |
| WASMS-L205 | Applicable State never observed | A State listed in `Interface.applicableStateRefs` (or any Application State when omitted) has no Observation on any Interaction of that Interface. Run `wasms matrix` for per-Interaction gaps. |
| WASMS-L206 | Observed assertion without evidence | `provenance.origin` is `"observed"` but `provenance.evidence` is empty (an Interaction's own provenance is exempt because its Observations hold evidence; each Observation with its own `observed` provenance is checked). For a Technology, evidence on its `indicators` counts too. |
| WASMS-L207 | Target Scope has no baseUrl | A Target Scope defines `urlRegex` without `baseUrl`, so tools cannot construct concrete request URLs. |
| WASMS-L208 | Auth Scheme of a Workflow-established session has no session check | A State with `establishedBy` uses an Auth Scheme without `sessionCheck`. A scanner then cannot tell an expired session from an expected authorization denial, so it either re-authenticates on every denial or misreads expiry as access control. |
| WASMS-L209 | No working request: no Observation got through and a required parameter has no default | An Interaction of a protocol whose requests are rendered has no Observation with disposition `allowed`, `redirected` or `partial`, and a parameter with `presence: "required"` or `in: "path"` has no `default`. Outbound Interactions are left out. No request that is meant to work can be built from the model. Add a `default` to the parameter, or record an Observation that got through. |
| WASMS-L210 | No Observation shows the stated operation | The `allowed` Observations of an Interaction record outcomes, and none has the `effect` that `operation.action` states. Either the operation or the outcomes are wrong, or the Interaction does more than it says. |
| WASMS-L211 | Outbound Interaction used where a request is sent | A Workflow step or an Auth Scheme's `sessionCheck` names an Interaction with `direction: "outbound"`. The application sends that request; no tool can, so the step or the check cannot run. |
| WASMS-L212 | Extension value that this tool does not understand | A Shape has a Kind named `x-…`, or an HTTP parameter is sent `in` a location named `x-…` ([ADR 0037](decisions/0037-open-lists.md)). The model is valid and tools keep the value. They cannot check or build a value of such a Shape, and they do not send such a parameter. |
| WASMS-L213 | Target Scope is named after its address | The name is only the host or the base URL. Name a Target Scope by its role, such as "Shop API": a tool that tests another deployment finds it by name, and the name stays true when the address changes ([Engagements](engagements.md#addresses-and-scope-rules)). |

---

## Mapping Checks (`WASMS-M002` – `WASMS-M007`)

These compare the model with captured traffic. `wasms import` runs them over the capture it reads, and the `check` and `map_traffic` tools of `wasms mcp` over the stored exchanges. Only exchanges from a capture count: requests that a scanner or a person recorded can be malformed on purpose. A check can show that a mapping is wrong, but never that it is right.

| Id | Level | Rule | Details |
| --- | --- | --- | --- |
| WASMS-M002 | error | Exchange belongs to no Interaction, or to several | Matched by path and [signature](protocols.md#interaction-identity-deduplication-signatures). A GraphQL or SOAP operation that a `rest` Interaction for the same address also covers belongs to two. Each operation of a GraphQL batch is matched on its own. Requests that a `no-fit` decision covers are reported here with its reason. |
| WASMS-M003 | error | Part of a request is not modelled | A path, query, header, body or operation value has no parameter, or its Shape does not fit. Headers that browsers add and session values are ignored. Shapes are compared only for requests that the server accepted. |
| WASMS-M004 | error | Request cannot be rebuilt from the model | The values are read out of the exchange through the model, rendered, and compared by meaning: key order, XML prefixes, layout and percent-encoding do not count. An Observation that gives a parameter another value than its exchange sent is reported too. Values that the model leaves out, such as passwords, are listed and are not an error. |
| WASMS-M005 | warning | Response signature does not tell results apart | A signature does not match its own exchange, or matches one with another disposition. |
| WASMS-M006 | warning | One Interaction may hold several operations | Its requests call several operations, have bodies without a field in common, or have a field such as `action` with several values. |
| WASMS-M007 | warning | Several Interactions may be one | Their paths differ only in a value that looks like an identifier. |

An exchange passes when it shows no error. One whose request body was cut when it was stored counts as not checked. Requests that a `skip` decision covers are left out, and listed with the reason above the results ([ADR 0031](decisions/0031-mapping-decisions.md)).

---

## Adding a New Lint Rule

1. Claim the next free ID in the appropriate range (`L0nn` error, `L1nn` mapped, `L2nn` scan-ready).
2. Document it in the tables above and register it in `LINT_RULES` in `packages/core/src/lint.ts` (the test suite fails automatically if the doc and code disagree).
3. Add a unit test in `packages/core/src/core.test.ts` verifying that the rule fires.
