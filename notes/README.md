# Notes: status, plans and work log

Non-normative planning notes. The specification itself is in [docs/](../docs/README.md); the open work is listed in [TODO.md](../TODO.md).

Last updated: 2026-12-20.

## Where things stand

| Area | State |
| --- | --- |
| Spec 0.6, `@wasms/core`, CLI, examples (M0–M4) | Done 2026-12-17. 0.6.0 is unreleased; breaking changes are allowed until 1.0. |
| Scanner integration | Done 2026-12-17, except the open items in [TODO-http-engine-integration.md](../TODO-http-engine-integration.md). |
| Explorer as editor (M7) | Done 2026-12-20, live on GitHub Pages. The changeset review queue waits for M5. |
| Store, changesets, importers (M5) | In progress: S1 (store core) built on `m5-store`. Plan: [m5-plan.md](m5-plan.md). |
| MCP server (M6), Burp extension (M8) | Not started. |

## Active work

Add a row before starting a piece of work, and remove it once the work is merged into `main`, so parallel sessions do not take the same piece.

| Work | Branch | Who | State |
| --- | --- | --- | --- |
| M5 S1: store core | `m5-store` | Claude, main WASMS session | Built and committed; S2–S4 next |
| M5 S4: HAR and Burp import (`@wasms/import`) | `claude/m5-import-7b68c8` (from `m5-store`) | Claude, S4 session | Committed; waits for the merge into `m5-store` |

## Files

| File | What it holds |
| --- | --- |
| [plan-0.6.md](plan-0.6.md) | The 0.6 decision log and milestones M0–M8. Still active for M5, M6 and M8. |
| [m5-plan.md](m5-plan.md) | The M5 plan. |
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
