# Controls

A Control is middleware that changes what a tester sees: a WAF, a rate limiter, bot detection, a CDN, an API gateway or an authenticating proxy. Recording Controls lets tools attribute blocks and 429s to the right cause, and lets testers record what they learned about getting past them.

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/control.json",
  "id": "ctl_01M8QEDC140000000000000014",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Login rate limit",
  "type": "rate-limiter",
  "technology": "express",
  "appliesTo": { "interactionRefs": ["int_01M8QEDC0S000000000000000S"] },
  "rateLimits": [
    {
      "limit": 5,
      "windowSeconds": 60,
      "key": "ip",
      "enforcementSignature": [{ "condition": "$statusCode == 429" }],
      "evidence": ["sha256:d9777e23…"]
    }
  ],
  "provenance": { "origin": "observed", "verified": true, "confidence": 0.95, "evidence": ["sha256:d9777e23…"] }
}
```

`type` comes from `registry/control-types.json` (`waf`, `rate-limiter`, `bot-detection`, `cdn`, `api-gateway`, `auth-proxy`, `load-balancer`); `technology` from `registry/technologies.json`.

## What a Control covers

`appliesTo` selects Interactions:

- `targetScopeRefs`, `interfaceRefs` and `interactionRefs`: an Interaction matches if it is listed, or its Interface or Target Scope is. These are alternatives (any one matches).
- `pathPattern` (a regular expression over the representation path) and `methods`: when given, they must also match.

Controls stack. Every Control whose selector matches an Interaction applies to it, and none overrides another. The only way to take an Interaction out of a Control is an explicit exemption:

```json
"exemptions": [{ "interactionRef": "int_…", "reason": "Health check bypasses the WAF", "evidence": ["sha256:…"] }]
```

`Graph.activeControls(interaction)` in `@wasms/core` returns the Controls that apply after exemptions; the explorer shows them on each Interaction.

## What a Control does

| Property | Content |
| --- | --- |
| `blockSignature` | Criteria that recognise this Control's block response. Observations with disposition `blocked` or `rate-limited` name the Control in `controlRef`. |
| `rateLimits` | Measured limits only: `limit`, `windowSeconds`, `key` (`ip`, `principal`, `session`, `parameter`, `global`, `other`), `keyName`, `scopeDescription`, `enforcementSignature`, `evidence`. Expected or target limits are not recorded. |
| `requiredClientTraits` | What a client must present to get through: `type` from `registry/client-trait-types.json` (`js-challenge`, `tls-fingerprint`, `http2-fingerprint`, `header-order`, `cookie`, `captcha`, `user-agent`, `ip-reputation`), a description and evidence. How to satisfy a trait is left to the tool running the test. |
| `triggers` | Payload classes observed to set the Control off: `{class, description?, evidence?}`, e.g. `sqli`, `xss`. |
| `bypasses` | Observed ways around it: `{description, interactionRef?, evidence?}`. |

A Control is a fact about the target. Findings about it, such as a rate limit keyed only by IP, are separate Finding documents that point at the Control in `targetRefs`.
