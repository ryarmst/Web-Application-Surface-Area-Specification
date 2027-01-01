# Decision records

Accepted architecture decisions. Each record names the review findings it resolves; the full discussion is in [notes/plan-0.6.md](../../notes/plan-0.6.md).

| ADR | Decision |
| --- | --- |
| [0001](0001-workflows-and-roles.md) | Workflows and roles |
| [0002](0002-storage-and-interchange.md) | Storage and interchange format |
| [0003](0003-identifiers.md) | Identifiers |
| [0004](0004-versioning.md) | Versioning and compatibility |
| [0005](0005-references.md) | References point from child to parent |
| [0006](0006-evidence.md) | Evidence exchanges and retention |
| [0007](0007-responses-and-dispositions.md) | Responses, outputs and dispositions |
| [0008](0008-interaction-signatures.md) | Interaction identity |
| [0009](0009-sessions-states-contexts-auth.md) | Sessions, States, Contexts and authentication |
| [0010](0010-expressions-and-value-sources.md) | Expressions and Input value sources |
| [0011](0011-provenance-and-verification.md) | Provenance and automatic verification |
| [0012](0012-schema-validity-and-lint-tiers.md) | Structural schemas and tiered lint |
| [0013](0013-shapes.md) | Shapes: short Kind names, dispatcher, inline by default |
| [0014](0014-vocabularies.md) | Vocabulary registries |
| [0015](0015-controls.md) | Controls: WAF, rate limiters and middleware |
| [0016](0016-protocols.md) | Protocols |
| [0017](0017-scanner-safety.md) | Scanner safety |
| [0018](0018-findings.md) | Findings |
| [0019](0019-testing-boundary.md) | Testing and orchestration live outside WASMS |
| [0020](0020-tooling.md) | Tooling |
| [0021](0021-navigation.md) | Navigation fields |
| [0022](0022-evidence-redaction-optional.md) | Evidence redaction is optional |
| [0023](0023-wire-evidence.md) | Wire records and batch timing beside HAR evidence |
| [0024](0024-request-templates.md) | WASMS materialises engine-neutral request templates |
| [0025](0025-portable-criteria-and-vectors.md) | A portable Criterion grammar and shared test vectors |
| [0026](0026-offline-verification-and-write-rules.md) | Offline verification and provenance write rules |
| [0027](0027-engagements.md) | Engagements hold scope, and review status is removed |
| [0028](0028-computation-steps.md) | A Workflow step can be a computation |
| [0029](0029-technologies.md) | Technology is an object |
| [0030](0030-review-rule.md) | Which language-model writes wait for review |
| [0031](0031-mapping-decisions.md) | Mapping decisions live in the model, and review status is separate from `verified` |
| [0032](0032-protocol-registry.md) | Protocols are entries of a registry, and a custom protocol names its signature |
| [0033](0033-parameter-defaults.md) | A parameter can carry a default value |
| [0034](0034-intended-access.md) | Intended access is part of the model |
| [0035](0035-operations.md) | An Interaction says what it does |
| [0036](0036-transport-style-direction.md) | Transport, style and direction |
| [0037](0037-open-lists.md) | Which closed lists are opened |
| [0038](0038-addresses-and-scope-rules.md) | The model describes the application at a reference address |
