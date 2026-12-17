# ADR 0006: Evidence exchanges and retention

- Status: Accepted
- Date: 2026-12-17
- Review findings: F1, Q6 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

0.5 Observations had free-text examples. Verification, replay and Findings all need the actual request and response, but a model must not become a full traffic archive or a store of credentials.

## Decision

- Evidence is a **HAR 1.2 entry**, stored as an Exchange (`schemas/evidence/exchange.json`) and addressed by `sha256:` of its canonical JSON with timing fields removed.
- Credentials and `tracking: secret` values are **redacted at ingest**; the Exchange records what was redacted. *Superseded by [ADR 0022](0022-evidence-redaction-optional.md): redaction is optional and off by default.*
- Observations, Findings, Controls and provenance refer to Exchanges by hash. Exports put them in `evidence/<hex>.json`.
- Retention: keep **representative samples** per Observation (first, latest, disposition changes), **cap body size** (default 256 KiB; the full body's hash and size are kept), **skip bodies of static and binary content**, and never purge or truncate **pinned** exchanges or ones linked to a Finding.

## Consequences

- `@wasms/core` implements hashing, redaction and retention (`toExchange`).
- A purge command belongs to the store (M5).
