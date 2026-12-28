import type { JsonValue } from "@wasms/rest-transformer";
import { createStore } from "zustand/vanilla";
import { notify } from "../../actions/notice";
import { remoteCompose } from "../../shell/popout";
import { layoutStore } from "../../store/layout";

/** Saves an Interaction or Observation to the application's Composer list, without leaving the current view. */
export function sendToComposer(slug: string, id: string): void {
  // The main window keeps the list, so a detached pane passes it on.
  const remote = remoteCompose();
  if (remote) return remote(slug, id);
  notify(`Sent to Composer as #${layoutStore.getState().saveComposerItem(slug, id)}`);
}

/** What was typed for one item. It may hold secrets, so it is kept in memory only. */
export interface Draft {
  values: Record<string, JsonValue>;
  scopeValues: Record<string, string>;
}
export const NO_DRAFT: Draft = { values: {}, scopeValues: {} };

export const draftStore = createStore<{ drafts: Record<string, Draft>; set(key: string, change: (d: Draft) => Draft): void }>()((set, get) => ({
  drafts: {},
  set: (key, change) => set({ drafts: { ...get().drafts, [key]: change(get().drafts[key] ?? NO_DRAFT) } }),
}));
