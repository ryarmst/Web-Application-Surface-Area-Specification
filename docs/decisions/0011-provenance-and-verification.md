# ADR 0011: Provenance and automatic verification

- Status: Accepted
- Date: 2026-12-17
- Review findings: F16, Q5, R5 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

Importers, scanners and LLMs will write to the model. People need to know where each fact came from and whether it has been checked, without reviewing every write.

## Decision

- Every top-level document requires compact **provenance**: `origin` (`observed`, `documented`, `inferred`, `manual`), `verified` and `confidence`, plus optional `source`, `sourceRef`, `evidence` and `notes`. Nested objects inherit it unless they override it.
- Machine writes go in directly with provenance. A fact becomes **verified automatically** when its evidence is replayed and matches its response signature, or when an independent source corroborates it.
- **LLM-only inferences never verify themselves.**
- Who changed what and when is audit data in the store, not part of documents.
- A changeset review queue is available but optional.

## Consequences

- `WASMS-L103` reports unverified inferences; `WASMS-L206` reports observed facts without evidence.
- Verification itself is implemented with the store (M5).
