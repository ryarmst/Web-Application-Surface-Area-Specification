# Notes: status, plans and work log

Non-normative planning notes. The specification itself is in [docs/](../docs/README.md); the open work is listed in [TODO.md](../TODO.md).

Last updated: 2026-12-23.

## Where things stand

| Area | State |
| --- | --- |
| Spec 0.6, `@wasms/core`, CLI, examples (M0–M4) | Done 2026-12-17. 0.6.0 is unreleased; breaking changes are allowed until 1.0. |
| Scanner integration | Done 2026-12-17, except the open items in [TODO-http-engine-integration.md](../TODO-http-engine-integration.md). |
| Explorer as editor (M7) | Done 2026-12-20, live on GitHub Pages. The changeset review queue came with M5. |
| Store, changesets, importers (M5) | Done 2026-12-22: store core, serve and explorer, evidence retention, HAR and Burp import, OpenAPI and verification. Plan and what it leaves open: [m5-plan.md](m5-plan.md). |
| LLM access (M6) | Plan accepted 2026-12-22: [m6-plan.md](m6-plan.md). Phase L1 (read-only `wasms mcp`) done and tried with language models; L2 to L5 not started. |
| Burp extension (M8) | Not started. |

## Active work

Add a row before starting a piece of work, and remove it once the work is merged into `main`, so parallel sessions do not take the same piece.

| Work | Branch | Who | State |
| --- | --- | --- | --- |
| Engagement object, `reviewStatus` removed (ADR 0027) | branch `engagements-workflows-technologies` | Claude, with Ryan | In review |
| Technology object (ADR 0029) | branch `engagements-workflows-technologies` | Claude, with Ryan | In review |
| Explorer design review: templates and Edit Mode | branch `engagements-workflows-technologies` | Claude, with Ryan | In review |
| Workflow editor in the Explorer, steps 1 to 3: blocks, order, connections, IF/ELSE, computation steps (ADR 0028) | branch `engagements-workflows-technologies` | Claude, with Ryan | In review |

## Files

| File | What it holds |
| --- | --- |
| [plan-0.6.md](plan-0.6.md) | The 0.6 decision log and milestones M0–M8. Still active for M5, M6 and M8. |
| [m5-plan.md](m5-plan.md) | The M5 plan. |
| [m6-plan.md](m6-plan.md) | The M6 plan and the state of its phases. |
| [worklog.md](worklog.md) | One entry per finished piece of work, with its commits. |
| [archive/](archive/) | Finished plans and reviews whose outcomes are already in the plans, docs or code. Kept for history; do not plan from them. |

## Working with several agents

- **One piece of work, one branch.** Branch from `main`. Sessions that run at the same time each use their own git worktree, so they never edit the same checkout.
- **Commits and pushes happen only when Ryan asks.** Pushing `main` redeploys the hosted explorer (GitHub Pages).
- **Checks before a commit:** `npm run generate:check && npm run build && npm test && npm run validate && npm run lint`, plus `npm run e2e` in `apps/explorer` for explorer changes. CI runs the same checks on every push.
- **Reviews by other models** (Gemini) are written to `gemini/` at the repository root, which `.git/info/exclude` keeps out of git. Assess each finding on its merits. Record what was adopted or declined in the plan or the commit message.
- **Record finished work** in [worklog.md](worklog.md) in one or two lines. The details belong in the commit message.
- **Move finished plans to [archive/](archive/)** and point any links at the new path.
- **Related repositories:** `~/projects/http-engine` (the scanning engine) and `~/Orchestrator` (the orchestrator, with its own `TODO.md`). WASMS does not depend on either ([ADR 0019](../docs/decisions/0019-testing-boundary.md)).
