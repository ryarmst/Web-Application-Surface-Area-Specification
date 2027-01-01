# Analysis Rules Reference

Analysis rules look for likely problems in a model or in the application it describes: a lower-privileged user allowed where a higher-privileged one is denied, a state-changing endpoint never tried without access, evidence that disagrees with what was recorded. The [lint rules](lint-rules.md) check that a model is correct and complete. Analysis rules are heuristics that can be wrong, so each result carries a confidence, and a result you have judged acceptable can be suppressed with a reason.

Analysis never blocks anything. `wasms analyze` exits with status `0` unless you pass `--strict`, and the explorer shows results without stopping a save.

```bash
npx wasms analyze examples/simple-spa
npx wasms analyze examples/*/ --json
npx wasms analyze my-model --rule WASMS-A004 --rule WASMS-A003
npx wasms analyze my-model --stale-after 30      # evidence older than 30 days is stale (WASMS-A013)
npx wasms analyze my-model --show-suppressed     # also list accepted results, with their reasons
npx wasms analyze my-model --strict              # exit 1 while any result is not suppressed
```

`wasms rules` lists the analysis rules after the lint rules.

---

## Confidence

| Confidence | Meaning |
| --- | --- |
| `high` | The result follows from the model or the evidence. It is usually a real problem or a recording mistake. |
| `medium` | A pattern that is often a problem. Expect to suppress some results. |
| `low` | A hint worth a look. Many results will be acceptable. |

Each rule has one confidence, given in the table below.

---

## Rules (`WASMS-A001` to `WASMS-A018`)

"Authentication flows" below are Interactions used by a Workflow whose `standardFlow` is `authentication`, `registration`, `password-reset`, `mfa-enrollment`, `mfa-challenge`, `logout`, `token-refresh`, `oauth2-authorization-code` or `oauth2-client-credentials`. Rules about access control leave them out, because sign-in and sign-up endpoints are open by design.

A State is "low-privilege" when it has no Roles, or none of its Roles has a name, slug or entitlement containing `admin`, `administrator`, `administration`, `internal`, `manage`, `management`, `staff`, `superuser`, `root`, `sysadmin`, `backoffice`, `ops`, `operator`, `moderator` or `support`.

An Interaction is "state-changing" when its `safety` is anything but `safe`. Without `safety`, a GraphQL mutation and any method other than `GET`, `HEAD` and `OPTIONS` count as state-changing.

| Id | Rule | Confidence | Details |
| --- | --- | --- | --- |
| WASMS-A001 | Evidence contradicts the recorded disposition | high | An exchange linked as an Observation's evidence fails the Observation's own `response.signature`. When the Observation has no signature of its own, the exchange matches another disposition's `defaultSignatures` on the Interface but not its own disposition's. Either way, the exchange may also match an Auth Scheme's `unauthenticatedSignature` while the disposition is not `unauthenticated`. The Auth Scheme is the State's, or for a State without one (Anonymous, say) each of the Interface's `authSchemeRefs`. Criteria that cannot be evaluated against the exchange are skipped. Needs stored exchanges. |
| WASMS-A002 | Observations of the same request disagree | medium | Two Observations of one Interaction share a State, Contexts and inputs (descriptions ignored) but record different dispositions. `rate-limited`, `error`, `blocked` and `other` are left out, since they depend on timing and load. Usually an input or Context differs in a way the model does not record. |
| WASMS-A003 | Privilege inversion | medium | A State is `allowed` an Interaction while another State, whose Roles include all of the first State's Roles and more, is `denied` it with the same Contexts. States without Roles and authentication flows are left out. The quick fix raises a `bfla` Finding. |
| WASMS-A004 | Access to another user's data with no Finding | medium | An `allowed` Observation has an input with `roleRelative.ownership: "other"`, and no Finding targets the Observation, and no Finding with code `idor` or `bopla` targets its Interaction. Resolve it with an IDOR Finding, or with a `behavior` Finding that records the access as expected. |
| WASMS-A005 | Privileged-looking endpoint open to low privilege | low | The Interaction's path, name or group contains one of the privileged words listed above, and an Observation shows it `allowed` for a low-privilege State. Authentication flows are left out. |
| WASMS-A006 | State-changing Interaction without a negative test | medium | A state-changing Interaction has Observations, but none is `denied` or `unauthenticated`. Authentication flows are left out, as are Interactions with an Observation whose outcome is `authenticate` or `deauthenticate` (sign-in and sign-out). The quick fix adds an Observation. |
| WASMS-A007 | Secret in a response to a low-privilege State | medium | An `allowed` Observation for a low-privilege State has a response body or header Shape that contains, at any depth and through `shapeRef`s, a Shape with `tracking: "secret"`. Authentication flows and Observations whose outcome is `authenticate` or `authorize` are left out, since they hand out tokens by design. |
| WASMS-A008 | Unused Observation output or Variable | low | A Variable that no `Input.variable` or `$vars.<name>` in the same Observation uses. Also, an output of an Observation that a Workflow step uses, when neither that Workflow nor a State it establishes reads it (as `$steps.<stepId>.outputs.<name>` or `$session.<name>`). |
| WASMS-A009 | Unsafe fuzzing | high | An input marked `fuzz` targets a parameter with `hints.doNotFuzz`, or belongs to an Interaction with `doNotFuzz`. Also reported: a state-changing Interaction with fuzz inputs when no Workflow that uses it has `teardown` steps to undo the changes. |
| WASMS-A011 | Session gap | medium | For a State with an Auth Scheme and a Principal or `establishedBy` Workflow: a session identifier, or a companion token's `sendAs`, that is not a cookie and that the State never sends in `request.inputs` (for companion tokens, the State's Observations may send it instead, including through an Input that names a declared parameter and inherits its location). Cookies are left out because a client's cookie jar sends them. A `body` location also accepts `soap-header`, `soap-body` and `message` inputs, and a name may be the last step of an input's path (`wsse:Username` matches `wsse:Security/wsse:UsernameToken/wsse:Username`). Also reported: a session with `expiresAfterSeconds` and neither a `refreshWorkflowRef` nor an `establishedBy` Workflow to renew it. |
| WASMS-A012 | Overlapping path or duplicate Shape | low | A literal path such as `/orders/latest` that a parameterised path with the same method on the same Interface, such as `/orders/{orderId}`, also matches. Also, two or more standalone Shapes with the same structure once names, descriptions, examples, tags, provenance and other metadata are ignored. |
| WASMS-A013 | Stale evidence | low | The newest evidence of an Observation is older than the limit (default 90 days, `--stale-after` to change). An exchange's `startedDateTime` gives its age. When that is missing, the time inside the Observation's id is used. Needs stored exchanges, and does not run without them. |
| WASMS-A014 | Orphan data flow | low | A standalone Shape with `semantic: "identifier"` that parameters or inputs send but no recorded response, output or outcome returns, so nothing in the model shows where its values come from. Also, an Entity that Principals own but no parameter, input, output or outcome refers to with `entityRef`. |
| WASMS-A015 | Dead Control or Auth Scheme | medium | A Control whose `appliesTo` selects no Interaction, and an Auth Scheme that no State uses through `authSchemeRef`. |
| WASMS-A016 | Possible CSRF gap | low | A state-changing Interaction, other than an authentication flow or sign-in and sign-out, runs on a `session-cookie` Auth Scheme (from its Interface's `authSchemeRefs` or its Observations' States) that records no defence against forged requests, and no Finding with code `csrf-protection` targets the Interaction or its Observations. A defence is a companion token with `purpose` `csrf` or no purpose, or an entry in `csrf.defenses` other than `none` and `same-site-cookie`. Tokens that are all `boundTo: none` count, and so do the token entries in `defenses`, only when they are accepted in headers alone. Interactions in `csrf.exemptInteractionRefs` are reported in any case. |
| WASMS-A017 | Access that the model says is not intended | high | An `allowed` Observation of a State that the Interaction's `intendedAccess` denies ([Roles & Principals](roles-and-principals.md#intended-access)). Also an `allowed` Observation on another Principal's object when the intention is `objects: "own"`: an input is `roleRelative` with ownership `other`, or a literal that `Principal.owns` gives to another Principal for the parameter's Entity and not to the acting one. Observations that a Finding targets are left out. The quick fix raises a `bfla` or `idor` Finding. States that no rule covers are not judged. |
| WASMS-A018 | Intended access was denied | low | A `denied` Observation of a State that `intendedAccess` allows, when that State has no `allowed` Observation on the Interaction. With `objects: "own"` it is reported only when the inputs show that the object is the State's own. Usually the session, an input or the rule is wrong. |

### Rules that read evidence

`WASMS-A001` and `WASMS-A013` need the stored exchanges in `evidence/`. `wasms analyze` loads them. The explorer runs the other rules after every edit, and runs these two only when you choose **Check evidence** in the Validator's Analysis group, because that loads every exchange that an Observation links as evidence. A check reports when the model has changed since it ran.

---

## Suppressions

A suppression records that a result has been looked at and is acceptable, with a reason. Suppressed results are hidden from `wasms analyze` (unless you pass `--show-suppressed`), from the Validator's counts, and from `--strict`.

Suppressions live with the model, in `.wasms/suppressions.json` inside the model's folder, so they can be committed and reviewed with it:

```json
{
  "suppressions": [
    {
      "key": "WASMS-A006:int_01M8QEDC0X000000000000000X",
      "rule": "WASMS-A006",
      "id": "int_01M8QEDC0X000000000000000X",
      "reason": "Order creation is covered by the manual test plan.",
      "createdAt": "2026-12-19T10:00:00.000Z"
    }
  ]
}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `key` | yes | The result's key: the rule, the id of the object the result is about, and for some rules a further detail (the exchange hash for `WASMS-A001`, the other Observations for `WASMS-A002`). `--json` output gives each result's key. |
| `rule` | yes | The rule id. |
| `id` | no | The object the result is about, so a reader can find it. |
| `reason` | no | Why the result is acceptable. |
| `createdAt` | no | When the suppression was recorded. |

A key stays the same while the objects it names keep their ids. If the result goes away, because the model changed or an id changed, its suppression no longer matches anything, and `wasms analyze` reports how many suppressions no longer match. Remove those entries when you see them.

Pass `--suppressions <file>` to read suppressions from another file.

In the explorer, **Suppress** on a result asks for a reason, and with results grouped by rule or object, **Suppress N** accepts a whole group. Under `wasms serve` they are written to `.wasms/suppressions.json`. Models kept in the browser store them in the browser. The bundled examples are read-only, so their results cannot be suppressed. Exporting a model as a zip includes its suppressions, and importing the folder reads them back.

---

## Adding an Analysis Rule

1. Claim the next free id, `WASMS-A019` onward. Ids are never reused.
2. Implement it in `analyzeGraph` in `packages/core/src/analysis.ts` and register it in `ANALYSIS_RULES`, with `evidence: true` if it needs exchange bodies.
3. Document it in the table above (a test fails when this page and `ANALYSIS_RULES` disagree).
4. Add a test in `packages/core/src/analysis.test.ts` with a model variant that triggers the rule and one that does not. Run `wasms analyze examples/*/` to check that the examples stay free of false positives.
