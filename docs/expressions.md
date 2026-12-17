# Expressions and value sources

WASMS has one runtime expression grammar. It is used in Input and binding `expression` fields, Workflow and step `outputs`, and Criterion `context` and `condition`. Observed values never go through it: they live in `literal` fields, which are never interpolated.

## Grammar

A string that starts with `$` is a single **bare expression**. Its value can be any JSON value:

```text
$steps.login.outputs.accessToken
$response.body#/items/0/id
$secrets.acme-store/customer-a
```

Any other string is a **template**. `{$…}` inside it interpolates an expression as text, `{{` is a literal `{` and `}}` is a literal `}`:

```text
Bearer {$session.accessToken}
{{"user": "{$inputs.username}"}}
```

An unmatched `}` or an unclosed `{$` is an error (`WASMS-L010`).

An expression is a root, an optional dotted path of segments (letters, digits, `_`, `-`) and an optional JSON Pointer after `#`. When the value before `#` is a string, it is parsed as JSON before the pointer is applied, so `$response.body#/id` works on a raw body.

## Roots

| Root | Value |
| --- | --- |
| `$inputs.<name>` | A Workflow input. |
| `$steps.<stepId>.outputs.<name>` | An output of an earlier step: the step's own `outputs` or, when the step names an `observationRef`, that Observation's outputs. |
| `$workflows.<workflowId>.outputs.<name>` | An output of a Workflow this one depends on. |
| `$principal.<field>` | The acting Principal (`id`, `username`, `roleRefs`…). |
| `$secrets.<handle>` | A secret value from the external secret store. The handle is everything after `$secrets.` and may contain `/`. |
| `$session.<name>` | An output of the Workflow that established the current State ([state.md](state.md)). |
| `$vars.<name>` | A Variable of the current Observation. |
| `$response`, `$request` | The current exchange: `.body`, `.header.<name>`, `.query.<name>`… |
| `$statusCode`, `$url`, `$method` | Shorthands for the current exchange. |

The linter checks `$vars` against declared Variables (`WASMS-L009`), `$session` against the establishing Workflow's outputs (`WASMS-L013`), and `$steps` against the Workflow's steps and their outputs (`WASMS-L016`).

`$principal.credential.secretRef` returns the secret's **handle**, never the secret. Use `$secrets.<handle>` for the value.

## Value sources

Inputs and Variables carry exactly one value source; Workflow bindings and Principal `owns` entries use a subset. See [observations.md](observations.md#inputs) for the full list. The rule that matters for expressions: use `literal` for what you saw, `expression` for what must be looked up at run time.

```json
{ "parameter": "displayName", "literal": "Alice {$not.an.expression}" }
```

sends `Alice {$not.an.expression}` unchanged.

## Computed values

`computed` calls a function from `registry/computed-functions.json` with named arguments, each a `literal` or an `expression`:

```json
{
  "parameter": "code_challenge",
  "computed": {
    "fn": "sha256",
    "args": { "input": { "expression": "$vars.verifier" }, "encoding": { "literal": "base64url" } }
  }
}
```

The standard functions are `extract`, `hmac`, `sha256`, `base64`, `url-encode`, `now`, `uuid`, `random` and `concat`; the registry lists their arguments. An engine may provide more under `x-` names. The linter reports unregistered names that lack the `x-` prefix (`WASMS-L102`).

## Library support

`@wasms/core` exports `parseExpression`, `parseTemplate`, `expressionsIn`, `resolveExpression`, `renderTemplate` and `escapeTemplateText`. `renderTemplate` returns the rendered value and the list of expressions it could not resolve; it never invents a value.
