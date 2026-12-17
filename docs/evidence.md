# Evidence

Evidence is a stored HTTP exchange: one HAR 1.2 entry, redacted and trimmed when it is ingested, and addressed by the sha256 hash of its content. Observations, Findings, Controls, technologies and provenance refer to exchanges by hash (`sha256:<64 hex>`).

## Exchange

An exchange file (`evidence/<hex>.json`, schema `evidence/exchange.json`):

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/evidence/exchange.json",
  "hash": "sha256:094a2d410788423362a799884e06b289011ddfe9bd9c25eb5ebada7d703c9a4b",
  "entry": { "request": { "method": "GET", "url": "https://api.acme-store.test/orders/7c9e…" }, "response": { "status": 404 } },
  "redactions": [{ "location": "request-header", "name": "Authorization", "reason": "credential header" }],
  "pinned": true,
  "source": "burp-import"
}
```

(`entry` abbreviated; it is a complete HAR entry.)

| Property | Meaning |
| --- | --- |
| `hash` | `sha256:` of the canonical form of `entry`. |
| `entry` | The HAR 1.2 entry after redaction and retention. |
| `redactions` | What was replaced with `[REDACTED]`, where, and why. |
| `truncated` | `{part, originalSize, originalHash}` when a body was cut to the size limit. |
| `bodyOmitted` | The response body was dropped as static or binary content. |
| `pinned` | Never purge or truncate. |
| `source` | The tool or import that produced it. |

## Hashing

The hash covers the entry as stored, serialised as canonical JSON (keys sorted, no whitespace) with `startedDateTime`, `time` and `timings` removed, so the same exchange captured twice has the same hash. `hashEntry()` in `@wasms/core` computes it, and the test suite checks every exchange in the examples.

## Redaction

Credentials are removed before anything is hashed or stored. By default the values of `Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key` and `X-Auth-Token` headers are replaced, along with request cookies and response cookies. Callers add header names, cookie names, query parameters and JSON Pointers into bodies (for values whose Shape is `tracking: secret`).

## Retention

WASMS does not keep all traffic. The policy for importers and the store ([ADR 0006](decisions/0006-evidence.md)):

- keep representative samples per Observation: the first, the latest, and any that changed the disposition; drop duplicates;
- cap bodies (default 256 KiB), keeping the full body's hash and size;
- drop bodies of static and binary content (images, fonts, audio, video, archives, PDFs, JavaScript, CSS);
- never purge or truncate pinned exchanges or exchanges linked to a Finding.

`toExchange(entry, {redaction, retention, pinned, source})` applies redaction, retention and hashing in one step. Purging belongs to the store and is not implemented yet.
