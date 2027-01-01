import { notify } from "../actions/notice";
import type { ChangesetInfo, ChangesetResult, Decision } from "../backends/types";
import { explorerStore } from "./explorer";

export type ChangesetAction = "accept" | "reject" | "revert";

const DONE: Record<ChangesetAction, string> = { accept: "Accepted", reject: "Rejected", revert: "Reverted" };

/** "accepted 28, rejected 1, 1 still waits": what became of the documents of a changeset. */
function outcome({ changeset, edited, rejected, waiting }: ChangesetResult): string {
  const n = (c: ChangesetInfo) => c.counts.put + c.counts.deleted;
  const parts = [changeset && `accepted ${n(changeset)}${edited ? ` (${n(edited)} with your edits)` : ""}`, rejected && `rejected ${n(rejected)}`, waiting && `${n(waiting)} still waiting`];
  const text = parts.filter(Boolean).join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Accepts, rejects or reverts a changeset of the open store-backed application (M5 S2). With a
 * `decision`, only the parts it names are accepted or rejected.
 * Accepting or reverting over later changes is refused with the conflicts unless `force`.
 * Once something changed, the application reloads (unsaved edits are kept) and the
 * history and review queue read again.
 */
export async function resolveChangeset(action: ChangesetAction, id: string, force = false, decision?: Decision): Promise<ChangesetResult> {
  const state = explorerStore().getState();
  const app = state.app;
  const backend = app?.backend;
  const call =
    decision ? backend?.decideChangeset?.bind(backend) && ((slug: string, chg: string, over?: boolean) => backend.decideChangeset!(slug, chg, decision, over)) : action === "accept" ? backend?.acceptChangeset?.bind(backend) : action === "reject" ? backend?.rejectChangeset?.bind(backend) : backend?.revertChangeset?.bind(backend);
  if (!app || !call) throw new Error(`${backend?.label ?? "This backend"} has no changesets.`);
  const result = await call(app.summary.slug, id, force);
  if (result.conflicts.length && !result.changeset) return result;
  if (decision ? result.changeset : action !== "reject") await explorerStore().getState().reloadFromDisk();
  explorerStore().getState().bumpChanges();
  void explorerStore().getState().refreshApps();
  notify(`${decision ? outcome(result) : `${DONE[action]} ${id}`}${force && result.conflicts.length ? `, overwriting ${result.conflicts.length} later ${result.conflicts.length === 1 ? "change" : "changes"}` : ""}`);
  return result;
}
