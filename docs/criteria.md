# Criteria

A **Criterion** is a condition evaluated against one HTTP exchange. WASMS uses Criteria in Workflow `successCriteria` and Action `criteria`, in Observation `response.signature`, Interface `defaultSignatures`, Control `blockSignature`, State `session` rules and Auth Scheme `sessionCheck` and `unauthenticatedSignature`. A list of Criteria matches when every Criterion in it matches; an empty list never matches.

```json
{ "type": "jsonpath", "context": "$response.body", "condition": "$.errors[0].extensions.code == 'FORBIDDEN'" }
```

| Property | Meaning |
| --- | --- |
| `type` | `simple` (default), `regex`, `jsonpath` or `xpath`. |
| `condition` | The test, in the grammar for its `type`. |
| `context` | The value tested by `regex`, `jsonpath` and `xpath`: an [expression or template](expressions.md), usually `$response.body` or `$response.header.<name>`. Required for those types; not used by `simple`. |
| `description` | Optional note for readers. |

The grammar below is deliberately small so that a scanning engine written in another language can evaluate Criteria exactly as `@wasms/core` does. The shared cases in [`test-vectors/criteria.json`](../test-vectors/criteria.json) are the reference. The linter reports a Criterion that does not parse, or that uses something outside this grammar, as `WASMS-L018`.

---

## `simple`

A boolean expression over [runtime expressions](expressions.md) and literals.

```
or      := and ("||" and)*
and     := unary ("&&" unary)*
unary   := "!" unary | compare
compare := operand (op operand)?
operand := expression | literal | "(" or ")"
op      := "==" | "!=" | "<" | "<=" | ">" | ">="
literal := 'text' | "text" | number | true | false | null
```

- `&&` binds tighter than `||`; `!` binds tightest. Use parentheses to group.
- An expression runs from `$` to the next whitespace, parenthesis or operator character, so `$response.body#/items/0/id` is one operand.
- Strings use single or double quotes. The escapes are `\\`, `\'`, `\"`, `\n`, `\t` and `\r`; any other escape is an error.
- Numbers are JSON numbers. They compare as IEEE 754 doubles, so `2` equals `2.0`.
- The whole condition matches only when it evaluates to `true`. A bare operand such as `$vars.flag` matches only when the value is the boolean `true`.

### Comparison

Comparison follows RFC 9535 §2.3.5.2 and never converts between types:

- `==` is true when both sides are the same JSON value. Arrays and objects compare structurally. `403 == '403'` is false.
- `<`, `<=`, `>`, `>=` compare two numbers numerically or two strings by Unicode scalar value (code point). Any other pair, such as a string and a number, is false for all four.
- `!=` is the negation of `==`.

### Unresolved values

An expression that cannot be resolved (a missing header, a pointer to an absent member) yields *Nothing*. Nothing equals only Nothing, so `$vars.missing == null` is false and `$vars.missing != 403` is true. Orderings involving Nothing are false. Evaluators report which expressions were unresolved so that a caller can tell "did not match" from "could not be checked".

---

## `regex`

`condition` is a regular expression searched for anywhere in `context` (not anchored). A `context` that is not a string is tested as its canonical JSON text ([Evidence](evidence.md#hashing)).

To work in both ECMAScript and Rust's `regex` crate, patterns are limited to the syntax the two share:

- Allowed: literals, `.`, character classes, `\d \w \s` and their negations, `\b`, anchors `^ $`, groups `( )`, non-capturing `(?: )`, named groups `(?<name> )`, alternation, and quantifiers `* + ? {n,m}` including lazy forms.
- Not allowed: lookahead and lookbehind, backreferences, possessive quantifiers, and inline flags other than a single leading `(?i)`.
- `(?i)` at the very start makes the whole pattern case-insensitive. Patterns are otherwise case-sensitive.
- Patterns match Unicode scalar values: `.` matches one whole character, including characters outside the Basic Multilingual Plane.

---

## `jsonpath`

`condition` is an RFC 9535 **singular query**, optionally followed by one comparison with a literal:

```
$.errors[0].extensions.code == 'FORBIDDEN'
$['data']['user']
$.items[-1].id != null
```

- Allowed segments: `.name`, `['name']`, `["name"]` and integer indexes `[n]`, where a negative index counts from the end.
- Not allowed: wildcards, slices, filters, unions and descendant segments (`..`). They select more than one node, so they cannot be compared unambiguously.
- `context` is parsed as JSON when it is a string. When it is not valid JSON the Criterion does not match.
- Without a comparison, the Criterion matches when the query selects a node, including a node whose value is `null`.
- With a comparison, the selected value is compared under the `simple` rules above. A query that selects nothing yields Nothing, so `$.missing == null` is false.

---

## `xpath`

`condition` is an XPath 1.0 expression evaluated against `context` parsed as XML. The result is converted with XPath's `boolean()` function: a non-empty node-set, a non-zero number, a non-empty string or `true()` matches.

```
//*[local-name()='faultcode'] = 'soap:Client'
//*[local-name()='Fault']
```

- Namespace prefixes in the expression are not bound, so match namespaced elements with `local-name()` as above.
- `context` that is not well-formed XML does not match.
- XPath 2.0 and later functions are not available.

---

## Evaluation scope

Criteria are evaluated against one exchange. `$statusCode`, `$method`, `$url`, `$request` and `$response` refer to it, and `$request.header.<name>` and `$response.header.<name>` match header names without regard to case. Within a Workflow step, the exchange is that step's; other roots (`$vars`, `$session`, `$steps`, `$inputs`) resolve as described in [Expressions](expressions.md).

## Library support

`@wasms/core` exports `evaluateCriterion(criterion, scope)`, `evaluateCriteria(list, scope)` and `criterionError(criterion)`. Evaluation returns `{ matched, unresolved, note? }` and throws `CriterionError` for a Criterion that does not parse.

---

**Next:** [Workflows](workflows.md)
