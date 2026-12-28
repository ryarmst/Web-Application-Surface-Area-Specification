import { technologyUse, type Graph, type ObjectType, type Technology } from "@wasms/core";
import { Bookmark, Columns3, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Menu, type MenuItem } from "../../components/Menu";
import { useSelect } from "../../components/objects";
import { TYPE_META, TYPE_ORDER } from "../../design/objectTypes";
import { appHref, navigate, useRoute } from "../../routing";
import { EngagementPicker } from "../../components/EngagementPicker";
import { useEngagement } from "../../store/engagement";
import { useExplorer } from "../../store/explorer";
import { useWritable } from "../../editors/fields";
import { groupsOf } from "../../model/vocab";
import { layoutStore, useLayout, type TableLayout } from "../../store/layout";
import { useInteractionFilter, visibleColumnIds } from "./shared";
import { HIDDEN_BY_DEFAULT, interactionColumns, interactionRows, objectColumns, objectRows, type Column, type InteractionRow, type Row } from "./columns";
import { BulkBar } from "./BulkBar";
import { DataGrid } from "./DataGrid";
import { applyQuery, EMPTY_QUERY, type TableQuery } from "./query";

const ROW_HEIGHT = { compact: 26, comfortable: 32 } as const;

/** Adds a column back after the last visible column that precedes it in the default order, keeping the user's arrangement. */
export function insertInOrder(visible: string[], id: string, order: string[]): string[] {
  const predecessors = new Set(order.slice(0, order.indexOf(id)));
  const at = Math.max(-1, ...visible.map((x, i) => (predecessors.has(x) ? i : -1))) + 1;
  return [...visible.slice(0, at), id, ...visible.slice(at)];
}

/**
 * The working surface as a table (plan 4.3): Interactions by default, any
 * object type on request. Rows are virtualised; columns can be chosen,
 * reordered, resized and sorted; filters can be saved by name.
 */
export function SurfaceView({ graph, sel }: { graph: Graph; sel?: string }) {
  const route = useRoute();
  const query0 = route.page === "app" ? route.query : {};
  const type = (query0.type && query0.type in TYPE_META ? query0.type : "interaction") as ObjectType;
  const select = useSelect();
  const slug = useExplorer((s) => s.app?.summary.slug)!;
  const validation = useExplorer((s) => s.validation.byId);
  const density = useLayout((s) => s.density);
  const tables = useLayout((s) => s.tables);
  const savedFilters = useLayout((s) => s.savedFilters).filter((f) => f.type === type);

  const engagement = useEngagement(graph);
  const { rows, columns } = useMemo((): { rows: Row[]; columns: Array<Column<Row>> } => {
    if (type === "interaction") {
      return { rows: interactionRows(graph, validation, engagement), columns: interactionColumns(graph.states, groupsOf(graph)) as unknown as Array<Column<Row>> };
    }
    return { rows: objectRows(graph, type), columns: objectColumns(graph, type, validation) };
  }, [graph, type, validation, engagement]);

  // The Interaction filter is shared with the graph; other types keep theirs while their table is open.
  const [shared, setShared] = useInteractionFilter(slug);
  const [local, setLocal] = useState<TableQuery>(EMPTY_QUERY);
  const query = type === "interaction" ? shared : local;
  const setQuery = type === "interaction" ? setShared : setLocal;
  const writable = useWritable();
  const [checked, setChecked] = useState<Set<string>>(new Set());
  useEffect(() => {
    setLocal(EMPTY_QUERY);
    setChecked(new Set());
  }, [type]);
  const onCheck = (ids: string[], on: boolean) =>
    setChecked((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  // Links from other views ("show its Interactions") arrive as ?interface=, ?scope= or ?technology=<id>: matched by id,
  // shown as removable chips, independent of which columns are visible.
  const linkFilter = type === "interaction" ? (query0.interface ? { key: "interface", id: query0.interface } : query0.scope ? { key: "scope", id: query0.scope } : query0.technology ? { key: "technology", id: query0.technology } : undefined) : undefined;
  const scoped = useMemo(() => {
    if (!linkFilter) return rows;
    if (linkFilter.key === "technology") {
      const technology = graph.get(linkFilter.id) as Technology | undefined;
      return technology ? rows.filter((r) => technologyUse(graph, technology, r.doc as unknown as InteractionRow["interaction"])) : [];
    }
    const field = linkFilter.key === "interface" ? "interfaceId" : "scopeId";
    return rows.filter((r) => (r as unknown as Record<string, string>)[field] === linkFilter.id);
  }, [graph, rows, linkFilter?.key, linkFilter?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const clearLink = () => navigate(appHref(slug, "surface", [], { sel, type: query0.type }));

  const layout: TableLayout = tables[type] ?? { columns: columns.filter((c) => !HIDDEN_BY_DEFAULT.has(c.id)).map((c) => c.id), widths: {} };
  // Columns new since the layout was saved (a State added) are shown at the end of the State columns.
  const visibleIds = visibleColumnIds(columns, tables[type]);
  const visibleKey = visibleIds.join();
  const visible = useMemo(() => visibleIds.map((id) => columns.find((c) => c.id === id)!), [columns, visibleKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => applyQuery(scoped, columns, query, visible), [scoped, columns, visible, query]);
  // Bulk actions apply to ticked rows that are shown: a filter that hides a ticked row
  // takes it out of the action (and a delete or undo may remove rows altogether).
  const ticked = useMemo(() => shown.filter((r) => checked.has(r.id)).map((r) => r.id), [shown, checked]);
  const hiddenTicked = useMemo(() => rows.filter((r) => checked.has(r.id)).length - ticked.length, [rows, checked, ticked]);

  const saveLayout = (next: Partial<TableLayout>) => {
    const base: TableLayout = { columns: visibleIds, widths: { ...layout.widths } };
    for (const c of columns) if (!(c.id in base.widths) && !visibleIds.includes(c.id)) base.widths[c.id] = c.width;
    layoutStore.getState().setTable(type, { ...base, ...next });
  };

  const selectedRow = sel ? (graph.observation(sel)?.interaction.id ?? sel) : undefined;
  const filtered = shown.length !== scoped.length || scoped.length !== rows.length;
  const active = query.text || Object.values(query.columns).some(Boolean) || linkFilter;
  const plural = TYPE_META[type].plural.toLowerCase();

  const columnItems: Array<MenuItem | "separator"> = [
    ...columns.map(
      (c): MenuItem => ({
        label: c.label,
        toggle: true,
        checked: visibleIds.includes(c.id),
        disabled: c.id === "name" || (type === "interaction" && c.id === "path"),
        onSelect: () => saveLayout({ columns: visibleIds.includes(c.id) ? visibleIds.filter((id) => id !== c.id) : insertInOrder(visibleIds, c.id, columns.map((x) => x.id)) }),
      }),
    ),
    "separator",
    { label: "Reset columns", onSelect: () => layoutStore.getState().setTable(type, undefined) },
  ];

  const filterItems: Array<MenuItem | "separator"> = [
    ...savedFilters.map((f): MenuItem => ({ label: f.name, onSelect: () => setQuery({ text: f.text, columns: f.columns, sort: f.sort }) })),
    ...(savedFilters.length ? ["separator" as const] : []),
    {
      label: "Save current filter…",
      disabled: !active && !query.sort,
      onSelect: () => {
        const name = window.prompt("Name this filter")?.trim();
        if (name) layoutStore.getState().saveFilter({ name, type, text: query.text, columns: query.columns, sort: query.sort });
      },
    },
    ...savedFilters.map((f): MenuItem => ({ label: `Delete “${f.name}”`, onSelect: () => layoutStore.getState().deleteFilter(f.name, type) })),
  ];

  return (
    <section className="view surface-view" aria-label="Surface">
      <header className="view-header">
        <select className="type-select" aria-label="Object type" value={type} onChange={(e) => navigate(appHref(slug, "surface", [], { sel, type: e.target.value === "interaction" ? undefined : e.target.value }))}>
          {TYPE_ORDER.filter((t) => graph.all(t).length).map((t) => (
            <option key={t} value={t}>
              {TYPE_META[t].plural}
            </option>
          ))}
        </select>
        <span className="muted mono">{filtered ? `${shown.length} of ${rows.length}` : rows.length} {plural}</span>
        {linkFilter && (
          <button className="chip" onClick={clearLink} title={linkFilter.key === "technology" ? "Show every Interaction" : `Show Interactions of every ${linkFilter.key === "scope" ? "Target Scope" : "Interface"}`}>
            {linkFilter.key === "scope" ? "on" : linkFilter.key === "technology" ? "using" : "in"} {graph.get(linkFilter.id)?.name ?? linkFilter.id} <X size={12} />
          </button>
        )}
        <input className="filter" type="search" placeholder={`Filter ${plural}`} aria-label={`Filter ${plural}`} value={query.text} onChange={(e) => setQuery({ ...query, text: e.target.value })} />
        {active && (
          <button
            className="btn small"
            onClick={() => {
              setQuery({ ...EMPTY_QUERY, sort: query.sort });
              if (linkFilter) clearLink();
            }}
          >
            Clear filters
          </button>
        )}
        {type === "interaction" && <EngagementPicker graph={graph} />}
        <Menu icon={<Bookmark size={14} />} title="Saved filters" items={filterItems} align="right" />
        <Menu icon={<Columns3 size={14} />} title="Columns" items={columnItems} align="right" />
      </header>
      {writable && ticked.length > 0 && <BulkBar graph={graph} type={type} ids={ticked} hidden={hiddenTicked} onClear={() => setChecked(new Set())} />}
      <DataGrid
        label={TYPE_META[type].plural}
        allRows={scoped}
        rows={shown}
        columns={visible}
        widths={layout.widths}
        query={query}
        onQuery={setQuery}
        onResize={(id, width) => saveLayout({ widths: { ...layout.widths, [id]: width } })}
        onReorder={(from, before) => {
          const ids = visibleIds.filter((id) => id !== from);
          ids.splice(ids.indexOf(before), 0, from);
          saveLayout({ columns: ids });
        }}
        selectedId={selectedRow}
        onSelect={select}
        onOpen={(id) => navigate(appHref(slug, "object", [id], { sel: id }))}
        rowHeight={ROW_HEIGHT[density]}
        checked={writable ? checked : undefined}
        onCheck={writable ? onCheck : undefined}
        editable={writable}
      />
    </section>
  );
}
