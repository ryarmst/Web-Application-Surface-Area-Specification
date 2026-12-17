# ADR 0023: Wire records and batch timing beside HAR evidence

- Status: Accepted
- Date: 2026-12-17
- Extends: [ADR 0006](0006-evidence.md)

## Context

Evidence is a HAR 1.2 entry addressed by the sha256 of its canonical JSON. HAR records a parsed request and response. A scanning engine also produces evidence that HAR cannot hold: request bytes that do not parse as HTTP (request smuggling and parser-differential probes), the HTTP/2 frames an exchange was sent in, connection reuse, and the timing of requests released together in a race-condition test. Putting this inside `entry` (for example as `_`-prefixed HAR custom fields) would change every existing hash and would hide bytes in a format that tools read as parsed HTTP.

## Decision

- A **wire record** (`schemas/evidence/wire.json`) holds exact bytes: `requestBytes` and `responseBytes` for HTTP/1.x, or `frames` for HTTP/2 and HTTP/3, plus connection details. It is stored as `wire/<hex>.json` and addressed by the sha256 of its canonical JSON without `$schema` and `hash`.
- An Exchange references it with `wireRef`, outside `entry`. The Exchange's `entry` still records the parsed view, and its hash is unchanged.
- An Exchange sent in a synchronised batch carries `batch`: an id shared by the batch, the synchronisation strategy, its size and the exchange's position, and the spreads of send and first-byte times.
- Retention applies to wire records as to exchanges: a wire record referenced by a pinned exchange or by a Finding's evidence is kept.

## Consequences

- Existing evidence and tools that read only `entry` are unaffected.
- Wire records can be large; the body-size cap does not apply to them, so a store should keep them only for exchanges that need them (Findings, smuggling and race tests).
- Readers that verify a wire record must use the same canonical JSON as for exchanges ([docs/evidence.md](../evidence.md#hashing)).
