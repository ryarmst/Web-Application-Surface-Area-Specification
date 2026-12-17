# Controls

A **Control** represents defensive middleware standing in front of part of an application—such as a **WAF**, **rate limiter**, **bot detection**, **CDN**, **API gateway**, or **auth proxy**.

Recording Controls lets testers and tools:
- Attribute `blocked` and `rate-limited` Observations to the specific defence that fired (`Observation.controlRef`);
- Know measured rate limits and observed trigger classes before launching automated scans;
- Document verified bypasses and exemptions alongside evidence.

---

## Example: Observed Rate Limit Control

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/control.json",
  "id": "ctl_01M8QEDC140000000000000014",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Login rate limit",
  "description": "5 attempts per 60 seconds per client IP.",
  "type": "rate-limiter",
  "technology": "express",
  "appliesTo": {
    "interactionRefs": ["int_01M8QEDC0S000000000000000S"]
  },
  "rateLimits": [
    {
      "limit": 5,
      "windowSeconds": 60,
      "key": "ip",
      "enforcementSignature": [
        { "condition": "$statusCode == 429" }
      ],
      "evidence": ["sha256:d9777e23…"]
    }
  ],
  "provenance": {
    "origin": "observed",
    "verified": true,
    "confidence": 0.95,
    "evidence": ["sha256:d9777e23…"]
  }
}
```

- `type` draws from [`registry/control-types.json`](../registry/control-types.json) (`waf`, `rate-limiter`, `bot-detection`, `cdn`, `api-gateway`, `auth-proxy`, `load-balancer`).
- `technology` draws from [`registry/technologies.json`](../registry/technologies.json) (e.g., `cloudflare`, `aws-waf`, `akamai`).

---

## How Controls Match Interactions (`appliesTo`, Stacking & Exemptions)

Rather than implicit hierarchy inheritance, every Control declares an explicit **`appliesTo`** selector ([ADR 0015](decisions/0015-controls.md)):

- **Ref selectors (`targetScopeRefs`, `interfaceRefs`, `interactionRefs`):** Combined with **OR**—an Interaction matches if it, its Interface, or its Target Scope is listed.
- **Traffic filters (`pathPattern`, `methods`):** Combined with **AND** alongside the ref selectors (or used alone to match across the app). `methods` is compared with the method the request is actually sent with: SOAP is always `POST`, and GraphQL over HTTP is `POST` unless the representation says otherwise.

**Controls stack:** Every matching Control applies simultaneously—one never silently overrides another. The only way to remove an Interaction from a Control is an explicit entry in `exemptions`:

```json
"exemptions": [
  {
    "interactionRef": "int_01M8…",
    "reason": "Health check bypasses the WAF.",
    "evidence": ["sha256:…"]
  }
]
```

In `@wasms/core`, call `graph.activeControls(interaction)` to get the effective list of Controls for any Interaction.

---

## What a Control Records

| Property | What to record |
| --- | --- |
| `blockSignature` | Criteria identifying responses produced by this Control (linked from `Observation.controlRef` on `blocked` or `rate-limited` results). |
| `rateLimits` | **Measured limits only** (never guessed or documented targets): `limit`, `windowSeconds`, `key` (`ip`, `principal`, `session`, `parameter`, `global`, `other`), optional `keyName`, `scopeDescription`, `enforcementSignature`, and `evidence`. |
| `requiredClientTraits` | Traits a client must satisfy to pass (`registry/client-trait-types.json`: `js-challenge`, `tls-fingerprint`, `http2-fingerprint`, `header-order`, `cookie`, `captcha`, `user-agent`, `ip-reputation`), recorded descriptively with `evidence`. |
| `triggers` | Payload classes observed to trigger a block (`{ class, description?, evidence? }`, e.g., `sqli`, `xss`, `path-traversal`). |
| `bypasses` | Observed ways around the Control (`{ description, interactionRef?, evidence? }`). |

> **Controls vs. Findings:** A Control records *the middleware as observed*. A security weakness in that Control—such as *"Login rate limit is keyed by IP only"*—is recorded as a separate **Finding** whose `targetRefs` point to both the Control and the Interaction.

---

**Next:** [Findings](findings.md) — recording behavioral conclusions and vulnerabilities.
