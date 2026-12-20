import { notify } from "../actions/notice";
import type { ChangesetResult } from "../backends/types";
import { explorerStore } from "./explorer";

export type ChangesetAction = "accept" | "reject" | "revert";

const DONE: Record<ChangesetAction, string> = { accept: "Accepted", reject: "Rejected", revert: "Reverted" };

/**
 * Accepts, rejects or reverts a changeset of the open store-backed application (M5 S2).
 * Accepting or reverting over later changes is refused with the conflicts unless `force`.
 * Once something changed, the application reloads (unsaved edits are kept) and the
 * history and review queue read again.
 */
export async function resolveChangeset(action: ChangesetAction, id: string, force = false): Promise<ChangesetResult> {
  const state = explorerStore().getState();
  const app = state.app;
  const backend = app?.backend;
  const call =
    action === "accept" ? backend?.acceptChangeset?.bind(backend) : action === "reject" ? backend?.rejectChangeset?.bind(backend) : backend?.revertChangeset?.bind(backend);
  if (!app || !call) throw new Error(`${backend?.label ?? "This backend"} has no changesets.`);
  const result = await call(app.summary.slug, id, force);
  if (result.conflicts.length && !result.changeset) return result;
  if (action !== "reject") await explorerStore().getState().reloadFromDisk();
  explorerStore().getState().bumpChanges();
  void explorerStore().getState().refreshApps();
  notify(`${DONE[action]} ${id}${force && result.conflicts.length ? `, overwriting ${result.conflicts.length} later ${result.conflicts.length === 1 ? "change" : "changes"}` : ""}`);
  return result;
}
