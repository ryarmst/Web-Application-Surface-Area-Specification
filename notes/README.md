# Notes: status, plans and work log

Non-normative planning notes. The specification itself is in [docs/](../docs/README.md); the open work is listed in [TODO.md](../TODO.md).

Last updated: 2027-01-01.

## Where things stand

| Area | State |
| --- | --- |
| Spec 0.6, `@wasms/core`, CLI, examples (M0–M4) | Done 2026-12-17. 0.6.0 is unreleased; breaking changes are allowed until 1.0. |
| Scanner integration | Done 2026-12-17, except the open items in [TODO-http-engine-integration.md](../TODO-http-engine-integration.md). |
| Explorer as editor (M7) | Done 2026-12-20, live on GitHub Pages. The changeset review queue came with M5. |
| Store, changesets, importers (M5) | Done 2026-12-22: store core, serve and explorer, evidence retention, HAR and Burp import, OpenAPI and verification. Plan and what it leaves open: [m5-plan.md](m5-plan.md). |
| LLM access (M6) | Plan accepted 2026-12-22: [m6-plan.md](m6-plan.md). Phase L1 (querying through `wasms mcp`) done and tried with language models. Phase L2 (`propose_changes`, the review rule, stale saves) done 2026-12-29, reviewed and tried with language models 2026-12-31; [two decisions](m6-plan.md#decisions-for-ryan) are open. Phase L3 (mapping traffic): design accepted, steps 1 and 2 of 4 built, and step 3 waits for the captures ([issue 17](https://github.com/ryarmst/Web-Application-Surface-Area-Specification/issues/17)) ([l3-design.md](l3-design.md)). L4 and L5 not started. |
| Burp extension (M8) | Not started. |

## Active work

Add a row before starting a piece of work, and remove it once the work is merged into `main`, so parallel sessions do not take the same piece.

| Work | Branch | Who | State |
| --- | --- | --- | --- |
| Review fixes: a Finding's last target, the `wasms` command on first install, custom protocols in the docs, `wasms init` and the agent quick start, the protocol registry (ADR 0032), and the model changes towards 1.0 (ADRs 0033 to 0038, [roadmap](../docs/roadmap-1.0.md)) ([PR 22](https://github.com/ryarmst/Web-Application-Surface-Area-Specification/pull/22)) | `claude/wonderful-cori-swho0c` | Claude | In review |
| Importer: requests that found nothing, ids that look like words, order of the files, WebSocket messages | `claude/rehearsal-fixes` | Claude Code (wasms-constructor session) | In review. |
| GraphQL batches no longer become an Interaction that fits every operation | `claude/graphql-batches` | Claude | In review |
| `wasms store revert` counts as a person's edit ([issue 18](https://github.com/ryarmst/Web-Application-Surface-Area-Specification/issues/18)) | `claude/revert-counts-as-person` | Claude | In review |
| `wasms verify`: imports that follow a language model's word about who asked, or what an answer means, confirm nothing ([ADR 0031](../docs/decisions/0031-mapping-decisions.md)) | `claude/model-named-users` | Claude | In review |

## Files

| File | What it holds |
| --- | --- |
| [plan-0.6.md](plan-0.6.md) | The 0.6 decision log and milestones M0–M8. Still active for M5, M6 and M8. |
| [m5-plan.md](m5-plan.md) | The M5 plan. |
| [m6-plan.md](m6-plan.md) | The M6 plan and the state of its phases. |
| [l3-design.md](l3-design.md) | The design of M6 phase L3, with the decisions it needs. |
| [worklog.md](worklog.md) | One entry per finished piece of work, with its commits. |
| [archive/](archive/) | Finished plans and reviews whose outcomes are already in the plans, docs or code. Kept for history; do not plan from them. |

## Working with several agents

- **One piece of work, one branch.** Branch from `main`. Sessions that run at the same time each use their own git worktree, so they never edit the same checkout.
- **Commits and pushes happen only when Ryan asks.** Pushing `main` redeploys the hosted explorer (GitHub Pages).
- **Checks before a commit:** `npm run generate:check && npm run build && npm test && npm run validate && npm run lint`, plus `npm run check:packages` for changes to a `package.json`, and `npm run e2e` in `apps/explorer` for explorer changes. CI runs the same checks on every push.
- **Reviews by other models** (Gemini) are written to `gemini/` at the repository root, which `.git/info/exclude` keeps out of git. Assess each finding on its merits. Record what was adopted or declined in the plan or the commit message.
- **Record finished work** in [worklog.md](worklog.md) in one or two lines. The details belong in the commit message.
- **Move finished plans to [archive/](archive/)** and point any links at the new path.
- **Related repositories:** [http-scan-engine](https://github.com/ryarmst/http-scan-engine) (the scanning engine, `http-engine` in older notes) and [The-Orchestrator](https://github.com/ryarmst/The-Orchestrator) (the orchestrator, with its [issues board](https://github.com/ryarmst/The-Orchestrator/issues), where the issues of every repository are kept, WASMS included). WASMS does not depend on either ([ADR 0019](../docs/decisions/0019-testing-boundary.md)).
