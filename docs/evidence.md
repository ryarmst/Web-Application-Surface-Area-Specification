# Evidence

**Evidence** is the proof behind a WASMS model: individual **HAR 1.2** HTTP request/response entries that are **trimmed at ingest** (and redacted only when the importer asks for it), then stored by the `sha256` hash of their canonical content.

Graph documents (Observations, Findings, Controls, Technologies, and `provenance`) never embed raw HTTP dumps—they reference exchanges cleanly by hash (`sha256:<64 hex chars>`).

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
| `state` | Name of the State that sent the request, when the recording said so. |
| `wireRef` | `sha256:` reference to a wire record holding the exact bytes (below). |
| `batch` | Set when the exchange was sent as part of a synchronised batch, such as a race-condition test (below). |

`state`, `wireRef` and `batch` sit outside `entry`, so adding them does not change the exchange's hash.

---

## Wire Records and Batches

HAR records a parsed request and response. It cannot hold bytes that do not parse as HTTP (a smuggling probe, a malformed chunked body), the HTTP/2 frames an exchange was sent in, or the timing of a batch of requests released together. Scanners that need those keep them in a **wire record** next to the exchange ([ADR 0023](decisions/0023-wire-evidence.md)):

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/evidence/wire.json",
  "hash": "sha256:5b1f…",
  "protocol": "h2",
  "frames": [
    { "direction": "sent", "type": 1, "flags": 4, "streamId": 1, "payload": "gocEh…" },
    { "direction": "sent", "type": 0, "flags": 1, "streamId": 1, "payload": "eyJxdHkiOjF9" }
  ],
  "connection": { "id": "c7", "reused": true, "alpn": "h2", "tlsVersion": "TLSv1.3" }
}
```

- Wire records live under `wire/<64-hex>.json`. `hash` covers the canonical JSON of the record without `$schema` and `hash`.
- `requestBytes` and `responseBytes` hold HTTP/1.x bytes exactly as written and read, base64-encoded. `frames` holds HTTP/2 or HTTP/3 frames in wire order: frame `type` and `flags` are the protocol's numeric values, and `payload` is base64.
- The exchange's `entry` still records the parsed view, so tools that only read HAR keep working.

An exchange sent in a batch records the batch's timing:

```json
"batch": {
  "id": "race-7f3a",
  "strategy": "http2-single-packet",
  "size": 20,
  "position": 4,
  "sendSpreadMicros": 180,
  "ttfbSpreadMicros": 2400
}
```

`strategy` names how the requests were synchronised (for example `http1-last-byte-sync` or `http2-single-packet`). `sendSpreadMicros` is the spread of last-byte send times across the batch and `ttfbSpreadMicros` the spread of times to first response byte. Every exchange in the batch carries the same `id`.

---

## Hashing

Exchange hashes, wire-record hashes and the byte form of computed-function arguments all use **canonical JSON** as defined by RFC 8785 (JSON Canonicalization Scheme):

- Object members are sorted by the UTF-16 code units of their names; no whitespace is written.
- Numbers are written in the shortest form that round-trips an IEEE 754 double, as ECMAScript's `Number.prototype.toString` does: `1.0` becomes `1`, `-0` becomes `0`, `1e21` becomes `1e+21`.
- Strings escape only `"`, `\\` and the control characters U+0000 to U+001F (`\b \f \n \r \t`, others as lowercase `\u00xx`); all other characters, including those outside the Basic Multilingual Plane, are written as UTF-8.

The hash is `sha256:` followed by the lowercase hex SHA-256 of the canonical text's UTF-8 bytes. [`test-vectors/canonical-json.json`](../test-vectors/canonical-json.json) and [`test-vectors/evidence.json`](../test-vectors/evidence.json) give cases for these edges and for exchange hashing and truncation.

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
   - Strips volatile timing fields (`startedDateTime`, `time`, `timings`) and serializes `entry` as canonical JSON ([Hashing](#hashing)), then computes `sha256`.
   - Capturing the exact same exchange twice produces the exact same hash (`hashEntry()` in `@wasms/core`), deduplicating storage automatically.

---

**Next:** [Authoring Guide](authoring.md) — walk through building and checking your first WASMS model.
