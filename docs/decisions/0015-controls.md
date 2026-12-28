# ADR 0015: Controls: WAF, rate limiters and middleware

- Status: Accepted
- Date: 2026-12-17
- Changed by: [ADR 0029](0029-technologies.md) (a Control names its product with `technologyRef`)
- Review findings: Q2, R4 ([notes/plan-0.6.md](../../notes/plan-0.6.md))

## Context

WAFs, rate limiters and bot defences change what a tester sees (blocks, 429s, challenges) but belonged to no object in 0.5.

## Decision

- A **Control** object with a registry `type` (`waf`, `rate-limiter`, `bot-detection`, `cdn`, `api-gateway`, `auth-proxy`, `load-balancer`).
- **Attachment by selector**: `appliesTo` lists Target Scope, Interface and Interaction refs (any match) and optional `pathPattern` and `methods` (all must match). Every matching Control applies; Controls **stack**. Only an explicit **exemption** removes an Interaction from a Control; observed **bypasses** are recorded with evidence.
- **Block signature** Criteria attribute `blocked` responses to the Control.
- **Rate limits are observed only**: `{limit, windowSeconds, key, enforcementSignature, evidence}`.
- **Required client traits** (JS challenge, TLS fingerprint, captcha…) are recorded descriptively; how to satisfy them is left to the orchestrator.
- **Triggers** record payload classes known to set the Control off.

## Consequences

- `Graph.activeControls(interaction)` resolves selectors minus exemptions.
