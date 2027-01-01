# Test vectors

Language-neutral cases for behaviour that every WASMS implementation must reproduce exactly. `@wasms/core` runs all of them (`packages/core/src/vectors.test.ts`); a scanning engine or any other implementation should run the same files.

| File | Covers | Specification |
| --- | --- | --- |
| [`criteria.json`](criteria.json) | Evaluating `simple`, `regex`, `jsonpath` and `xpath` Criteria, and rejecting invalid ones | [docs/criteria.md](../docs/criteria.md) |
| [`expressions.json`](expressions.json) | Resolving bare expressions and templates: pointers, escaping, case-insensitive headers, unresolved values | [docs/expressions.md](../docs/expressions.md) |
| [`computed-functions.json`](computed-functions.json) | Every registered computed function, with a fixed clock and random-byte source | [docs/expressions.md](../docs/expressions.md#standard-computed-functions) |
| [`canonical-json.json`](canonical-json.json) | RFC 8785 canonical JSON and its sha256 | [docs/evidence.md](../docs/evidence.md#hashing) |
| [`evidence.json`](evidence.json) | Exchange hashing, UTF-8 truncation and static content types | [docs/evidence.md](../docs/evidence.md) |
| [`signatures.json`](signatures.json) | Interaction signatures of every protocol and of custom (`x-`) protocols, and the signature of every Interaction in `examples/` | [docs/protocols.md](../docs/protocols.md#interaction-identity-deduplication-signatures) |

Each file has a `description` and a `vectors` list (`evidence.json` groups its cases by topic). A case gives its inputs and one expected result: a value, `matched`, a list of `unresolved` expression sources, or `error: true` when the input must be rejected.

Expected values were computed independently of `@wasms/core` (digests with Python's `hashlib` and `hmac`). The exception is `signatures.json`: the signatures of the five named protocols were written by `@wasms/core` before their parts moved to `registry/protocols.json`, to show that the move changed none. When a vector and an implementation disagree, check the specification before changing the vector.
