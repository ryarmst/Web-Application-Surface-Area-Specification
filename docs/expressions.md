# Expressions & Value Sources

WASMS makes a strict separation between **observed data** and **runtime lookups**:
- Observed or fixed values live in **`literal`** fields and are **never parsed or interpolated**. Even a template-injection payload like `${7*7}` or `{$not.an.expression}` is preserved verbatim:
  ```json
  { "parameter": "displayName", "literal": "Alice ${7*7} {$literal}" }
  ```
- Dynamic values live in **`expression`** fields (plus Workflow/step `outputs` and Criterion `context`/`condition`) and use **one unified grammar**.

---

## Expression Grammar

An `expression` string takes one of two forms:

### 1. Bare Expression (Single `$name…` Token)
A string that starts with `$` followed by a letter and contains no whitespace or braces evaluates to **any JSON value** (string, number, boolean, array, or object):

```text
$steps.login.outputs.accessToken
$response.body#/items/0/id
$secrets.acme-store/customer-a
```

### 2. Template String (Everything Else)
Any other string—including strings starting with literal `$100`—is parsed as a template. Embed expressions inside text using `{$…}`, and escape literal braces as `{{` and `}}`:

```text
Bearer {$session.accessToken}
$100 for {$vars.item}
{{"user": "{$inputs.username}"}}
```

An unclosed `{$` or unmatched `}` is a lint error (`WASMS-L010`).

### Path & JSON Pointer Syntax
An expression consists of:
1. A **root** (from the table below);
2. Optional dot-separated **segments** (`[A-Za-z0-9_-]+`);
3. An optional **JSON Pointer** after `#` (for example, `$response.body#/user/id`). When the target before `#` is a raw JSON string, it is parsed automatically before applying the pointer.

---

## Supported Expression Roots

| Root | What it resolves to | Validated by linter? |
| --- | --- | --- |
| `$inputs.<name>` | An input passed into the current Workflow. | — |
| `$steps.<stepId>.outputs.<name>` | An output from an earlier Workflow step (either the step's own `outputs` or its `observationRef`'s `outputs`). Workflows only. | `WASMS-L016`, `WASMS-L017` |
| `$workflows.<workflowId>.outputs.<name>` | An output from a Workflow listed in `dependsOn`. | — |
| `$session.<name>` | An output of the Workflow named by the State's `establishedBy`. | `WASMS-L013` |
| `$vars.<name>` | A Variable declared on the current Observation. | `WASMS-L009` |
| `$secrets.<handle>` | The **secret value** looked up from an external secret store. Everything after `$secrets.` is the handle (may include `/`). | — |
| `$principal.<field>` | Metadata on the acting Principal (`id`, `username`, `roleRefs`, `credential.secretRef`). | — |
| `$response`, `$request` | Current exchange fields: `.body`, `.header.<name>`, `.query.<name>`. | — |
| `$statusCode`, `$url`, `$method` | Shorthands for the current exchange. | — |

> **Common pitfall — handles vs. secret values:**
> `$principal.credential.secretRef` returns the **handle name** (e.g., `"acme-store/customer-a"`), *never* the password itself. To supply the actual secret at run time, always use **`$secrets.<handle>`** (for example, `$secrets.acme-store/customer-a`).

### `$steps` belongs to Workflows

`$steps` only resolves while a Workflow runs, so an Interaction's Observations must not use it (`WASMS-L017`). When one step needs a value produced by another, the Workflow step passes it through its `bindings`, and the Observation records the value as it was observed: a `literal`, a Variable, or an `external` source. This keeps an Interaction usable from any Workflow. The [OAuth example](../examples/oauth-flow) binds the authorization `code` and PKCE `code_verifier` this way.

The linter also checks `$steps`, `$vars`, and `$session` references inside `computed` arguments and Criteria.

### Text that looks like an expression

A literal text value that is itself a single `$name` token (for example, the currency code `$USD`) cannot be written as a template, because it reads as a bare expression. Record such a value with `literal`.

---

## Computed Values (`computed`)

When a parameter must be calculated per request—such as a PKCE `code_challenge`, an HMAC signature over the request body, a CSRF token extracted from a prior page, or a fresh timestamp—use **`computed`** with a function from [`registry/computed-functions.json`](../registry/computed-functions.json):

```json
{
  "parameter": "code_challenge",
  "computed": {
    "fn": "sha256",
    "args": {
      "input": { "expression": "$vars.verifier" },
      "encoding": { "literal": "base64url" }
    }
  }
}
```

Each argument in `args` is explicitly tagged as `{ "literal": … }` or `{ "expression": "…" }`.

### Standard Computed Functions

| Function (`fn`) | Typical use |
| --- | --- |
| `extract` | Pull a value (e.g., CSRF token) from an earlier response via JSON Pointer, XPath, header name, or regex. |
| `hmac` | Sign a message (such as `$request.body`) with a `$secrets.<handle>` key (`sha256`, `sha1`, `sha512`). |
| `sha256` | Compute a SHA-256 digest (`hex`, `base64`, or `base64url`). |
| `base64` | Base64-encode a value (`standard` or `url` variant). |
| `url-encode` | Percent-encode a string. |
| `now` | Current timestamp (`unix`, `unix-ms`, or `iso8601`). |
| `uuid` | Fresh random UUID v4. |
| `random` | Random string of a given `length` and `alphabet` (`hex`, `alnum`, `digits`). |

*(Need to join values together? Use a template string like `"{$vars.prefix}-{$vars.id}"` instead of a function.)*

Execution engines may add custom functions using an `x-` prefix (for example, `x-aws-sigv4`). Unregistered names without `x-` trigger a `mapped`-level lint warning (`WASMS-L102`).

---

## Library Support (`@wasms/core`)

`@wasms/core` exports `parseExpression`, `parseTemplate`, `expressionsIn`, `resolveExpression`, `renderTemplate`, and `escapeTemplateText`. `renderTemplate()` never invents missing values—it returns both the rendered output and the exact list of unresolved expressions so callers can prompt the user or halt safely.

---

**Next:** [Shapes, Kinds & Encodings](shapes.md) — describing value types and wire encodings.
