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
| `detection` | Set when an automated scan produced the Finding: tool, job, test case, parameter and payload (below). |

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

## Write-Back from Scans

Scanning runs outside WASMS ([ADR 0019](decisions/0019-testing-boundary.md)). An orchestrator turns WASMS objects into requests ([Materialization](materialization.md)), an engine sends them, and an analyser writes conclusions back. Results come back in one of two forms:

- An **Observation** on the Interaction that was tested, when the result is a fact about how the application behaved for one State and input: for example, Customer B reading Customer A's order returned `404`. This is how a scan fills in the authorization matrix.
- A **Finding**, when the result is a conclusion worth tracking or reporting: for example, SQL injection in `orderId`. A Finding targets the Interaction (and the Observation, when one was written) and lists the evidence.

Both carry `detection` and provenance that name the scanner:

```json
{
  "$schema": "https://wasms.dev/schemas/0.6/core/finding.json",
  "id": "fnd_01M9…",
  "applicationRef": "app_01M8QEDC1N000000000000001N",
  "name": "SQL injection in orderId",
  "kind": "vulnerability",
  "code": "injection",
  "targetRefs": ["int_01M8QEDC0W000000000000000W"],
  "severity": "high",
  "status": "open",
  "evidence": ["sha256:3f0c…"],
  "externalKey": "scan:job-2026-12-17-04:sqli-numeric:orderId",
  "detection": {
    "tool": "http-engine/0.1.0",
    "jobRef": "job-2026-12-17-04",
    "testCaseRef": "sqli-numeric",
    "interactionRef": "int_01M8QEDC0W000000000000000W",
    "baseObservationRef": "obs_01M8QEDC1B000000000000001B",
    "stateRef": "st_01M8QEDC0C000000000000000C",
    "parameter": "orderId",
    "payload": { "set": "sqli-numeric", "hash": "sha256:9e1d…", "index": 14, "value": "1 OR 1=1" },
    "detectedAt": "2026-12-17T14:03:11Z"
  },
  "provenance": { "origin": "observed", "verified": false, "confidence": 0.8, "source": "http-engine/0.1.0" }
}
```

- `provenance.origin` is `observed` and `source` names the tool. Set `verified: false` until a person or a confirmation check has looked at it.
- `detection.parameter` is the WASMS parameter name the payload went into (a slot's `parameter` in the request template). `payload.hash` is the content hash of the payload set, so a result can be reproduced with the same payloads.
- `jobRef` and `testCaseRef` are identifiers in the orchestrator and the test-case library. WASMS stores them but does not resolve them.
- To keep a rerun from creating a duplicate Finding, give `externalKey` a value derived from what was found rather than when: for example, test case, Interaction and parameter. The writer updates the Finding that has the same key.
- A scanner writing an Observation also sets `detection` there, and adds the exchange to `evidence`. Observations from scans are ordinary Observations; the linter treats them like any other.

The Finding "Other customers' orders return 404" in [`examples/simple-spa`](../examples/simple-spa/findings/fnd_01M8QEDC1P000000000000001P.json) was written back by an authorization scan in this form.

---

## Querying Findings

Testers author Findings directly, and external scanners or orchestrators write them back with `provenance` and `detection` identifying the run. In `@wasms/core`, call `graph.findingsFor(id)` to retrieve every Finding targeting an object.

---

**Next:** [Evidence](evidence.md) — how captured HTTP traffic is redacted, hashed, and retained.
