# ADR 0028: A Workflow step can be a computation

- Status: Accepted
- Date: 2026-12-27
- Changes: [ADR 0010](0010-expressions-and-value-sources.md) (the standard computed functions)

## Context

A `computed` value could only fill one binding. A value that several steps need, such as a PKCE verifier and the challenge made from it, or a token taken out of a page and then decoded, had nowhere to live: the function had to be repeated, and a random one gave a different value each time. Functions could not be chained, and no branch could depend on a result.

The standard functions could encode, hash and extract, but not change text, count or decode.

## Decision

- A step names exactly one of `interactionRef`, `workflowRef` or **`computed`**. A computation step calls one function and sends nothing.
- Its result is its only output, **`value`**: `$steps.<stepId>.outputs.value`. The step's name says what the value is.
- It succeeds when the function gives a value, and fails when an argument is unresolved, the function reports an error or it finds nothing. `onSuccess` and `onFailure` work as for other steps.
- It has no exchange and no State, so its arguments and Criteria read only `$inputs`, `$steps`, `$workflows` and `$secrets` (`WASMS-L020`), and it takes no `bindings`, `successCriteria`, `outputs`, `observationRef`, `stateRef` or `contextRefs`.
- Four functions join the registry: `add`, `replace`, `base64-decode` and `url-decode`, with exact rules and shared test vectors.

## Alternatives

- **Several named results in one step.** Results that use each other would need an order, which JSON objects do not have. Two steps say the same thing plainly.
- **A script.** It would tie the model to one engine's language, and running a model would mean running its code.

## Consequences

- `computed` in a binding stays. It is still the only way to compute over the finished request, such as an HMAC of `$request.body`.
- Engines that run Workflows must handle a step without a request.
