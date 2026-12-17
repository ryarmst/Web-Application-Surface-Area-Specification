# ADR 0022: Evidence redaction is optional

- Status: Accepted
- Date: 2026-12-17
- Supersedes: the redaction part of [ADR 0006](0006-evidence.md)

## Context

ADR 0006 redacted credentials in every evidence exchange at ingest: credential headers, all cookies, and listed body values. The system will run in a secured deployment, and the values that redaction removed (session cookies, tokens, `Set-Cookie` responses) are the ones replay, automatic verification and Finding reproduction need.

## Decision

- Evidence is stored **as captured** by default.
- Redaction remains available: an importer passes rules to `toExchange` (header names, cookie names or all cookies, query parameters, JSON Pointers into JSON bodies). `CREDENTIAL_HEADERS` lists the usual credential headers. Rules apply to request and response alike.
- When redaction runs it still happens before hashing, and the Exchange records what was replaced in `redactions`.
- The model graph is unchanged: credentials are still referenced by `$secrets` handles and sessions are still produced by Workflows, and `WASMS-L011` still reports literal secrets in the graph. This decision is about evidence only.

## Consequences

- Evidence directories hold live credentials and must be protected like the traffic they came from. Sharing a graph outside the deployment means re-importing with redaction rules or leaving `evidence/` out.
- The example graphs keep their redacted evidence; it remains valid.
