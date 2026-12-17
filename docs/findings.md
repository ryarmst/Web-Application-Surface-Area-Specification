# Findings

A Finding records a conclusion about the target. It is either a **behaviour** (how the application handles something, whether or not that is a problem) or a **vulnerability** (a problem to report and fix). WASMS keeps the facts and links; a separate system reports vulnerabilities and can sync status back through `externalKey`.

## Common properties

| Property | Meaning |
| --- | --- |
| `kind` | Required: `behavior` or `vulnerability`. |
| `code` | Category from `registry/finding-codes.json`: `idor`, `bfla`, `bopla`, `injection`, `xss`, `ssrf`, `open-redirect`, `rate-limiting`, `session-management`, `authentication`, `graphql-introspection`, `xxe`… |
| `targetRefs` | Required. What the Finding is about: Interactions, Interfaces, Controls, Shapes, Auth Schemes, any document. |
| `evidence` | Exchange hashes. Exchanges linked to a Finding are never purged. |
| `status` | Lifecycle; the allowed values depend on `kind`. |
| `externalKey` | The id in the reporting system, such as a ticket key. |

## Behaviour

A behaviour Finding needs `state`, a sentence describing the behaviour. `status` is `observed`, `confirmed`, `refuted` or `outdated`. `severity`, `classifications` and `remediation` are not allowed.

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
  "provenance": { "origin": "observed", "verified": true, "confidence": 0.95, "evidence": ["sha256:094a2d41…"] }
}
```

## Vulnerability

A vulnerability Finding needs `severity` (`critical`, `high`, `medium`, `low`, `info`). `status` is `open`, `confirmed`, `fixed`, `retest-passed`, `accepted-risk` or `false-positive`. It may add `classifications` (`cwe` as `CWE-<n>`, `owasp`, `asvs`) and `remediation`. `state` is not allowed.

```json
{
  "kind": "vulnerability",
  "code": "rate-limiting",
  "name": "Login rate limit is keyed by IP only",
  "targetRefs": ["int_01M8QEDC0S000000000000000S", "ctl_01M8QEDC140000000000000014"],
  "severity": "low",
  "status": "open",
  "classifications": { "cwe": ["CWE-307"], "owasp": ["A07:2021"], "asvs": ["V2.2.1"] },
  "remediation": "Add a per-account limit with progressive delay alongside the IP limit.",
  "externalKey": "ACME-142"
}
```

(Envelope properties omitted.)

## Where Findings come from

Testers write them by hand; scanners and test orchestrators write them back with provenance naming the run ([ADR 0019](decisions/0019-testing-boundary.md)). `Graph.findingsFor(id)` lists the Findings that target a document.
