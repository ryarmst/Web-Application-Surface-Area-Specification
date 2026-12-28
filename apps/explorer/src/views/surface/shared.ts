import type { Engagement, Graph, LintFinding } from "@wasms/core";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { groupsOf } from "../../model/vocab";
import type { TableLayout } from "../../store/layout";
import { HIDDEN_BY_DEFAULT, interactionColumns, interactionRows, type Column, type Row } from "./columns";
import { applyQuery, EMPTY_QUERY, type TableQuery } from "./query";

/**
 * The Interaction filter the Surface Table and the graph share (plan 5.3):
 * one per open application, kept for the session. A filter set in either
 * view applies in the other.
 */
interface SharedFilter {
  slug?: string;
  query: TableQuery;
  set(slug: string, query: TableQuery): void;
}

export const sharedFilterStore = createStore<SharedFilter>()((set) => ({
  query: EMPTY_QUERY,
  set: (slug, query) => set({ slug, query }),
}));

/** The shared filter of one application; another application's filter reads as empty. */
export function useInteractionFilter(slug: string): [TableQuery, (query: TableQuery) => void] {
  const query = useStore(sharedFilterStore, (s) => (s.slug === slug ? s.query : EMPTY_QUERY));
  return [query, (next) => sharedFilterStore.getState().set(slug, next)];
}

export const filterActive = (query: TableQuery) => !!query.text.trim() || Object.values(query.columns).some(Boolean);

/**
 * The columns a table shows: its saved layout, with State columns added since
 * the layout was saved at the end, or the default set.
 */
export function visibleColumnIds<R extends Row>(columns: Array<Column<R>>, layout: TableLayout | undefined): string[] {
  const base = layout ?? { columns: columns.filter((c) => !HIDDEN_BY_DEFAULT.has(c.id)).map((c) => c.id), widths: {} };
  const known = new Set(Object.keys(base.widths).concat(base.columns));
  return [...base.columns.filter((id) => columns.some((c) => c.id === id)), ...columns.filter((c) => c.id.startsWith("state:") && !known.has(c.id) && layout).map((c) => c.id)];
}

/**
 * Ids of the Interactions the filter keeps, matched exactly as the table
 * matches them (free text over the visible columns); undefined when the
 * filter is empty.
 */
export function matchingInteractions(graph: Graph, validation: Map<string, LintFinding[]>, query: TableQuery, layout: TableLayout | undefined, engagement?: Engagement): Set<string> | undefined {
  if (!filterActive(query)) return undefined;
  const columns = interactionColumns(graph.states, groupsOf(graph)) as unknown as Array<Column<Row>>;
  const visible = visibleColumnIds(columns, layout).map((id) => columns.find((c) => c.id === id)!);
  return new Set(applyQuery(interactionRows(graph, validation, engagement) as unknown as Row[], columns, { ...query, sort: undefined }, visible).map((r) => r.id));
}
