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

### Resolution Rules

These rules make resolution identical across implementations. The cases in [`test-vectors/expressions.json`](../test-vectors/expressions.json) are the reference.

- A segment or pointer token selects an object's own member, or an array element by its canonical decimal index (`0`, `1`, … but not `01`). Nothing else resolves: `$vars.list#/length` and `$vars.constructor` are unresolved.
- Header and cookie names after `$request.header.`, `$response.header.`, `$request.cookie.` and `$response.cookie.` match without regard to case.
- `null`, `0`, `false` and the empty string are resolved values. Only a missing value is unresolved.
- A bare expression keeps its JSON type. Inside a template, a string is inserted as is and any other value as its canonical JSON ([Evidence](evidence.md#hashing)), so `{$vars.obj}` writes keys in sorted order.

---

## Supported Expression Roots

| Root | What it resolves to | Validated by linter? |
| --- | --- | --- |
| `$inputs.<name>` | An input passed into the current Workflow. | — |
| `$steps.<stepId>.outputs.<name>` | An output from an earlier Workflow step (the step's own `outputs`, its `observationRef`'s `outputs`, or a computation's `value`). Workflows only. | `WASMS-L016`, `WASMS-L017` |
| `$workflows.<workflowId>.outputs.<name>` | An output from a Workflow listed in `dependsOn`. | — |
| `$session.<name>` | An output of the Workflow named by the State's `establishedBy`. | `WASMS-L013` |
| `$vars.<name>` | A Variable declared on the current Observation. | `WASMS-L009` |
| `$secrets.<handle>` | The **secret value** looked up from an external secret store. Everything after `$secrets.` is the handle (may include `/`). | — |
| `$principal.<field>` | Metadata on the acting Principal (`id`, `username`, `roleRefs`, `credential.secretRef`). | — |
| `$request.<member>` | The request being built or sent: `.method`, `.url` (absolute, with query), `.path` (path only, no query string), `.body` (the exact body text as sent), `.header.<name>`, `.cookie.<name>`, `.query.<name>`. | `WASMS-L010` |
| `$response.<member>` | The response received: `.status`, `.body`, `.header.<name>`, `.cookie.<name>`. | `WASMS-L010` |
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

To use one computed value in several steps, or to pass it through more than one function, make it a [computation step](workflows.md#computation-steps).

### Standard Computed Functions

| Function (`fn`) | Arguments (default) | Result |
| --- | --- | --- |
| `extract` | `from`, `path`, `regex`, `type` | A value taken from `from` (below). |
| `replace` | `input`, `regex`, `with` (empty) | `input` with every match of `regex` replaced by the text `with`. |
| `add` | `value`, `by` (1) | The sum, as a number. A negative `by` subtracts. |
| `hmac` | `algorithm` (`sha256`), `key`, `message`, `encoding` (`hex`) | HMAC of `message` with `key`. `algorithm` is `sha256`, `sha1` or `sha512`; `key` is usually `$secrets.<handle>`. |
| `sha256` | `input`, `encoding` (`hex`) | SHA-256 digest of `input`. |
| `base64` | `input`, `variant` (`standard`) | `standard` is RFC 4648 §4 with `=` padding; `url` is §5 without padding. |
| `base64-decode` | `input` | The text that `input` encodes, in either alphabet, padded or not. |
| `url-encode` | `input` | Every byte of the UTF-8 encoding except the RFC 3986 unreserved characters (`A–Z a–z 0–9 - . _ ~`) becomes `%XX` with uppercase hex. |
| `url-decode` | `input` | `input` with every `%XX` decoded as UTF-8. `+` is left as it is. |
| `now` | `format` (`unix`) | `unix` (whole seconds, as a number), `unix-ms` (number) or `iso8601` (UTC with milliseconds, e.g. `2026-06-17T10:00:00.123Z`). |
| `uuid` | — | A random version 4 UUID in lowercase. |
| `random` | `length` (16), `alphabet` (`alnum`) | `length` characters from `hex` (lowercase), `digits` or `alnum` (`0–9 A–Z a–z`). |

Exact behaviour, so that every engine computes the same value:

- **Bytes.** A string argument is used as its UTF-8 bytes. Any other value is used as the UTF-8 bytes of its canonical JSON.
- **Digest encodings.** `hex` is lowercase. `base64` is padded. `base64url` is unpadded.
- **`random`.** Characters are chosen by rejection sampling from random bytes: with an alphabet of *n* characters, a byte *b* is used only when *b* < 256 − (256 mod *n*), and then gives the character at index *b* mod *n*. This avoids bias towards the first characters.
- **`uuid`.** Sixteen random bytes with the version and variant bits set as RFC 9562 §5.4 requires.
- **`extract`.**
  - With `type: "header"`, `path` is a header name, looked up without regard to case in an object of headers.
  - With `type: "json-pointer"`, `path` is a JSON Pointer, and a string `from` is parsed as JSON first.
  - With `type: "xpath"`, `path` is an XPath 1.0 expression over `from` parsed as XML, and the result is converted with `string()`.
  - Without `type`: `header` when `path` does not start with `/`; otherwise `json-pointer` when `from` is, or parses as, JSON; otherwise `xpath`.
  - With `regex`, the value is capture group 1 of the first match in the extracted value, or in `from` itself when there is no `path`.
- **`replace`.** `regex` is in the [portable subset](criteria.md), and `with` is used as is: `$1` in it is plain text.
- **`add`.** `value` and `by` are JSON numbers, or strings written as one. They are added as IEEE 754 doubles. Anything else, or a term or sum beyond ±(2^53 − 1), is an error.
- **Decoding.** `base64-decode` and `url-decode` fail when the input is malformed or its bytes are not UTF-8.
- **Unresolved arguments.** If an argument's expression cannot be resolved, the function is not run and the value is unresolved. Engines must not substitute a default.

The cases in [`test-vectors/computed-functions.json`](../test-vectors/computed-functions.json) are the reference, including fixed clock and random-byte inputs.

*(Need to join values together? Use a template string like `"{$vars.prefix}-{$vars.id}"` instead of a function.)*

Execution engines may add custom functions using an `x-` prefix (for example, `x-aws-sigv4`). Unregistered names without `x-` trigger a `mapped`-level lint warning (`WASMS-L102`).

---

## Library Support (`@wasms/core`)

`@wasms/core` exports `parseExpression`, `parseTemplate`, `expressionsIn`, `resolveExpression`, `renderTemplate`, and `escapeTemplateText`. `renderTemplate()` never invents missing values—it returns both the rendered output and the exact list of unresolved expressions so callers can prompt the user or halt safely.

`computeValue(computed, scope, options)` runs a computed function. `options.now` and `options.randomBytes` replace the clock and random source, for tests and for reproducible runs.

---

**Next:** [Shapes, Kinds & Encodings](shapes.md) — describing value types and wire encodings.
