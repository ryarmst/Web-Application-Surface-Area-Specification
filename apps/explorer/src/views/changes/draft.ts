import { Graph, validateDocument, type SchemaError, type WasmsDocument } from "@wasms/core";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { explorerStore, type ExplorerState } from "../../store/explorer";
import { NO_DRAFT, type Draft } from "./model";

const KEY = "wasms.changes";

const read = (): Record<string, Draft> => {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "{}") as Record<string, Draft>;
  } catch {
    return {};
  }
};

/** Undelivered decisions, by changeset. They outlive a reload of the page, but not the tab. */
const draftStore = createStore<{ drafts: Record<string, Draft> }>()(() => ({ drafts: read() }));

export function setDraft(id: string, draft: Draft): void {
  const { [id]: _old, ...others } = draftStore.getState().drafts;
  const empty = !Object.keys(draft.marks).length && !Object.keys(draft.edits).length;
  const drafts = empty ? others : { ...others, [id]: draft };
  draftStore.setState({ drafts });
  try {
    sessionStorage.setItem(KEY, JSON.stringify(drafts));
  } catch {
    // Too large to keep, or not allowed. They still last until the page is closed.
  }
}

export const useDraft = (id: string): Draft => useStore(draftStore, (s) => s.drafts[id]) ?? NO_DRAFT;

export const schemaErrorsOf = (doc: WasmsDocument): SchemaError[] => validateDocument(doc).errors;

/** A state for the edit form in which the model is as proposed. An edit goes to `onEdit` and not to the model. */
export function proposalStore(graph: Graph, id: string, onEdit: (doc: WasmsDocument) => void): StoreApi<ExplorerState> {
  const base = explorerStore().getState();
  const errors = (doc: WasmsDocument | undefined) => new Map(doc ? [[id, schemaErrorsOf(doc)]] : []);
  return createStore<ExplorerState>()((set, get) => ({
    ...base,
    app: { ...base.app!, graph },
    schemaErrors: errors(graph.get(id) as WasmsDocument | undefined),
    edit(_label, { upsert }) {
      const app = get().app!;
      const doc = upsert.find((d) => d.id === id);
      if (!doc) return false;
      const docs = [...app.graph.documents.values()].map((d) => (d.doc.id === id ? { ...d, doc } : d));
      set({ app: { ...app, graph: new Graph(docs, { reuse: app.graph }) }, schemaErrors: errors(doc) });
      onEdit(doc);
      return true;
    },
  }));
}
