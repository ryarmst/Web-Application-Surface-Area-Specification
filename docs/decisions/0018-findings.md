# ADR 0018: Findings

- Status: Accepted
- Date: 2026-12-17
- Review findings: F14, R13 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

0.5 Findings recorded behaviour only. Vulnerabilities were to be reported elsewhere, but needed a structured hand-off.

## Decision

- One Finding object with a required **`kind`**: `behavior` (requires `state`; status `observed | confirmed | refuted | outdated`) or `vulnerability` (requires `severity`; status `open | confirmed | fixed | retest-passed | accepted-risk | false-positive`; optional CWE/OWASP/ASVS classifications and remediation).
- Findings point at what they affect (`targetRefs`: Interactions, Interfaces, Controls, Shapes…) and at evidence by hash.
- An **`externalKey`** links to the reporting system, so status can round-trip.

## Consequences

- A separate system reports vulnerabilities; WASMS keeps the facts and links.
