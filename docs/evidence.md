# Evidence

**Evidence** is the proof behind a WASMS model: individual **HAR 1.2** HTTP request/response entries that are **trimmed at ingest** (and redacted only when the importer asks for it), then stored by the `sha256` hash of their canonical content.

Graph documents (Observations, Findings, Controls, technologies, and `provenance`) never embed raw HTTP dumps—they reference exchanges cleanly by hash (`sha256:<64 hex chars>`).

---

## Exchange File Format

Exchanges live under `evidence/<64-hex>.json` (validated against `schemas/evidence/exchange.json`):

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/evidence/exchange.json",
  "hash": "sha256:094a2d410788423362a799884e06b289011ddfe9bd9c25eb5ebada7d703c9a4b",
  "entry": {
    "request": {
      "method": "GET",
      "url": "https://api.acme-store.test/orders/7c9e…"
    },
    "response": {
      "status": 404
    }
  },
  "redactions": [
    {
      "location": "request-header",
      "name": "Authorization",
      "reason": "credential header"
    }
  ],
  "pinned": true,
  "source": "burp-import"
}
```

*(HAR `entry` abbreviated above; real files store a full HAR 1.2 entry.)*

| Property | Meaning |
| --- | --- |
| `hash` | `sha256:` digest of the canonical form of `entry`. |
| `entry` | The HAR 1.2 entry *after* redaction and retention trimming. |
| `redactions` | When redaction was requested: everything replaced with `[REDACTED]`, where it appeared, and why. |
| `truncated` | One `{ part, originalSize, originalHash }` entry (or an array when both request and response bodies were cut) when a body exceeded the byte limit. |
| `bodyOmitted` | `true` when the response body was dropped as static or binary content. |
| `pinned` | `true` prevents automatic retention purging or truncation. |
| `source` | Tool or import run that captured the exchange. |

---

## Ingest Pipeline: Redact (optional) → Trim → Hash

In `@wasms/core`, `toExchange(rawHarEntry, options)` performs the steps in order:

1. **Redaction (only when requested):**
   - By default exchanges are stored **as captured**: WASMS is meant to run in a secured deployment, and credentials, cookies, and tokens in evidence are useful for replay and verification ([ADR 0022](decisions/0022-evidence-redaction-optional.md)).
   - An importer that must strip values passes `redaction` rules: header names (`CREDENTIAL_HEADERS` lists `Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie`, `X-Api-Key`, and `X-Auth-Token`), cookie names or `allCookies` (applied to request and response cookies), query parameters, and JSON Pointers into JSON bodies.
   - Every replacement becomes `[REDACTED]` and is logged in `redactions`. Redaction runs before hashing, so a redacted exchange is addressed by its redacted content.
2. **Retention & Size Trimming ([ADR 0006](decisions/0006-evidence.md)):**
   - **Drop static/binary bodies** (images, fonts, audio, video, PDFs, archives, CSS, JS) while keeping request/response metadata and headers.
   - **Cap body size** (default **256 KiB**) for the request and the response body independently, cutting at a UTF-8 character boundary and preserving each body's `originalSize` and `originalHash` in `truncated`.
   - **Sample smartly (store-level policy):** Keep representative samples per Observation (`first`, `latest`, `representative`, and any `disposition-change`); drop redundant duplicates.
   - **Never purge or truncate** exchanges marked `pinned: true` or referenced by any **Finding**.
3. **Content-Addressed Hashing:**
   - Strips volatile timing fields (`startedDateTime`, `time`, `timings`) and serializes `entry` as canonical JSON (sorted keys, no extra whitespace), then computes `sha256`.
   - Capturing the exact same exchange twice produces the exact same hash (`hashEntry()` in `@wasms/core`), deduplicating storage automatically.

---

**Next:** [Authoring Guide](authoring.md) — walk through building and checking your first WASMS model.
