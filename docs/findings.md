# Findings

A **Finding** records a higher-level conclusion about the application, linked to the objects it affects (`targetRefs`) and the traffic that proves it (`evidence`).

Every Finding declares a required `kind` separating two distinct use cases:
- **`behavior`** — How the application behaves, whether good, neutral, or noteworthy (for example, *"GraphQL introspection is disabled"* or *"Other customers' orders return 404"*).
- **`vulnerability`** — A security issue to track, report, and retest (with `severity`, `classifications`, `remediation`, and an optional `externalKey` linking to your issue tracker or reporting platform).

WASMS stores the technical facts and links; an external reporting system produces client reports and can sync lifecycle status back via `externalKey`.

---

## Common Properties (Both Kinds)

| Property | Purpose |
| --- | --- |
| `kind` | *(Required)* `behavior` or `vulnerability`. |
| `targetRefs` | *(Required, non-empty)* IDs of affected objects: Application, Interface, Interaction, Observation, Control, State, Workflow, or Shape. |
| `status` | *(Required)* Lifecycle status (allowed values depend on `kind`). |
| `code` | Category from [`registry/finding-codes.json`](../registry/finding-codes.json) (`idor`, `bfla`, `bopla`, `injection`, `xss`, `ssrf`, `open-redirect`, `rate-limiting`, `session-management`, `graphql-introspection`, `xxe`, …). |
| `evidence` | Exchange hashes supporting this conclusion. Exchanges linked to a Finding are **never purged** by retention rules. |
| `externalKey` | Stable ID in an external tracker (e.g. `"ACME-142"`) so re-exports update rather than duplicate tickets. |

---

## Behavioral Findings (`kind: "behavior"`)

Use `kind: "behavior"` to capture security-relevant posture that testers should know on future engagements.
- **Required:** `state` (a concise description of the observed behavior) and `status` (`observed`, `confirmed`, `refuted`, or `outdated`).
- **Disallowed:** `severity`, `classifications`, and `remediation`.

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/finding.json",
  "id": "fnd_01M8QEDC1P000000000000001P",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Other customers' orders return 404",
  "kind": "behavior",
  "code": "idor",
  "targetRefs": ["int_01M8QEDC0W000000000000000W"],
  "state": "Requests for another customer's order return 404 Not Found with the same body as a non-existent order.",
  "status": "confirmed",
  "evidence": ["sha256:094a2d41…"],
  "provenance": {
    "origin": "observed",
    "verified": true,
    "confidence": 0.95,
    "evidence": ["sha256:094a2d41…"]
  }
}
```

---

## Vulnerability Findings (`kind: "vulnerability"`)

Use `kind: "vulnerability"` for security issues that need remediation and retesting.
- **Required:** `severity` (`critical`, `high`, `medium`, `low`, `info`) and `status` (`open`, `confirmed`, `fixed`, `retest-passed`, `accepted-risk`, or `false-positive`).
- **Optional:** `classifications` (`cwe` as `CWE-<n>`, `owasp`, `asvs`) and `remediation`.
- **Disallowed:** `state`.

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/finding.json",
  "id": "fnd_01M8QEDC1Q000000000000001Q",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "Login rate limit is keyed by IP only",
  "kind": "vulnerability",
  "code": "rate-limiting",
  "targetRefs": [
    "int_01M8QEDC0S000000000000000S",
    "ctl_01M8QEDC140000000000000014"
  ],
  "severity": "low",
  "status": "open",
  "classifications": {
    "cwe": ["CWE-307"],
    "owasp": ["A07:2021"],
    "asvs": ["V2.2.1"]
  },
  "remediation": "Add a per-account limit with progressive delay alongside the IP limit.",
  "externalKey": "ACME-142",
  "provenance": {
    "origin": "observed",
    "verified": true,
    "confidence": 0.95
  }
}
```

---

## Querying Findings

Testers author Findings directly, and external scanners or orchestrators write them back with `provenance` identifying the run ([ADR 0019](decisions/0019-testing-boundary.md)). In `@wasms/core`, call `graph.findingsFor(id)` to retrieve every Finding targeting an object.

---

**Next:** [Evidence](evidence.md) — how captured HTTP traffic is redacted, hashed, and retained.
