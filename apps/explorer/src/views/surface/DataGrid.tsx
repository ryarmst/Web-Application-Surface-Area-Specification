import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, MoreHorizontal } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { openContextMenu, onObjectContextMenu } from "../../actions/ContextMenu";
import type { Column, Row } from "./columns";
import { CellEditor } from "./CellEditor";
import { distinctValues, nextSort, type TableQuery } from "./query";

export interface DataGridProps<R extends Row> {
  label: string;
  /** All rows, for filter choices. */
  allRows: R[];
  /** Rows after filtering and sorting. */
  rows: R[];
  columns: Array<Column<R>>;
  widths: Record<string, number>;
  query: TableQuery;
  onQuery(query: TableQuery): void;
  onResize(column: string, width: number): void;
  onReorder(column: string, before: string): void;
  selectedId?: string;
  onSelect(id: string): void;
  onOpen(id: string): void;
  rowHeight: number;
  /** Rows ticked for bulk actions; omit to hide the checkbox column. */
  checked?: Set<string>;
  onCheck?(ids: string[], on: boolean): void;
  /** Allows inline editing of columns that define `edit`. */
  editable?: boolean;
}

/**
 * A virtualised table (plan 4.3) laid out with CSS grid, so thousands of rows
 * stay smooth. Headers sort and can be dragged to reorder or resized by their
 * right edge; a filter row sits under them.
 */
export function DataGrid<R extends Row>(props: DataGridProps<R>) {
  const { rows, columns, widths, query, onQuery, selectedId, onSelect, rowHeight } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<string>();
  const lead = props.onCheck ? ["28px"] : [];
  const template = useMemo(() => [...lead, ...columns.map((c) => `${widths[c.id] ?? c.width}px`), "32px"].join(" "), [columns, widths, lead.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [editing, setEditing] = useState<{ id: string; column: string }>();
  const anchor = useRef<string | undefined>(undefined);
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => scroller.current, estimateSize: () => rowHeight, overscan: 6 });
  // Filter choices come from every row: computed once per data change, not on every scroll frame.
  const choices = useMemo(() => new Map(columns.filter((c) => c.filter === "select").map((c) => [c.id, distinctValues(props.allRows, c)])), [props.allRows, columns]);
  // Rows are memoised; these refs keep their callbacks stable.
  const handlers = useRef({ onSelect, onOpen: props.onOpen, click: (_id: string, _e: ReactMouseEvent) => {}, edit: (_id: string, _c: string) => {}, check: (_id: string, _on: boolean) => {} });
  handlers.current = {
    onSelect,
    onOpen: props.onOpen,
    // Ctrl or Cmd ticks one row; Shift ticks the range from the last clicked row; a plain click selects.
    click: (id, e) => {
      if (props.onCheck && e.shiftKey && anchor.current) {
        const from = rows.findIndex((r) => r.id === anchor.current);
        const to = rows.findIndex((r) => r.id === id);
        if (from >= 0 && to >= 0) {
          props.onCheck(rows.slice(Math.min(from, to), Math.max(from, to) + 1).map((r) => r.id), true);
          return;
        }
      }
      anchor.current = id;
      if (props.onCheck && (e.ctrlKey || e.metaKey)) props.onCheck([id], !props.checked?.has(id));
      else onSelect(id);
    },
    edit: (id, column) => props.editable && setEditing({ id, column }),
    check: (id, on) => props.onCheck?.([id], on),
  };
  const stable = useMemo(
    () => ({
      select: (id: string) => handlers.current.onSelect(id),
      open: (id: string) => handlers.current.onOpen(id),
      click: (id: string, e: ReactMouseEvent) => handlers.current.click(id, e),
      edit: (id: string, column: string) => handlers.current.edit(id, column),
      check: (id: string, on: boolean) => handlers.current.check(id, on),
      done: () => setEditing(undefined),
    }),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const selectedIndex = rows.findIndex((r) => r.id === selectedId);

  useEffect(() => {
    if (selectedIndex >= 0) virtual.scrollToIndex(selectedIndex, { align: "auto" });
  }, [selectedIndex]); // eslint-disable-line react-hooks/exhaustive-deps

  const move = (delta: number) => {
    const next = rows[Math.min(rows.length - 1, Math.max(0, (selectedIndex < 0 ? -1 : selectedIndex) + delta))];
    if (next) onSelect(next.id);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLTextAreaElement) return;
    const mod = event.ctrlKey || event.metaKey;
    if (event.key === "ArrowDown" || event.key === "j") move(1);
    else if (event.key === "ArrowUp" || event.key === "k") move(-1);
    else if (event.key === "Home") move(-rows.length);
    else if (event.key === "End") move(rows.length);
    else if (event.key === "PageDown") move(Math.floor((scroller.current?.clientHeight ?? 400) / rowHeight));
    else if (event.key === "PageUp") move(-Math.floor((scroller.current?.clientHeight ?? 400) / rowHeight));
    else if (event.key === "Enter" && selectedId) props.onOpen(selectedId);
    else if (event.key === "F2" && selectedId && props.editable) {
      const first = columns.find((c) => c.edit);
      if (first) setEditing({ id: selectedId, column: first.id });
    } else if (event.key === "x" && selectedId && props.onCheck) props.onCheck([selectedId], !props.checked?.has(selectedId));
    else if (mod && event.key === "a" && props.onCheck) props.onCheck(rows.map((r) => r.id), true);
    else if (event.key === "Escape" && props.checked?.size && props.onCheck) props.onCheck([...props.checked], false);
    else if (event.key === "ContextMenu" && selectedId) {
      const box = scroller.current!.getBoundingClientRect();
      openContextMenu(selectedId, box.left + 40, box.top + 80);
    } else return;
    event.preventDefault();
  };

  const startResize = (column: Column<R>, event: ReactPointerEvent<HTMLSpanElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const start = widths[column.id] ?? column.width;
    let width = start;
    const grid = scroller.current!;
    const onMove = (e: PointerEvent) => {
      width = Math.max(48, Math.min(800, start + e.clientX - startX));
      // Rebuilt by column id: several columns can share a width, so the template string cannot be searched.
      grid.style.setProperty("--cols", [...lead, ...columns.map((c) => `${c.id === column.id ? width : (widths[c.id] ?? c.width)}px`), "32px"].join(" "));
    };
    const done = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", done);
      handle.removeEventListener("pointercancel", done);
      grid.style.removeProperty("--cols");
      props.onResize(column.id, Math.round(width));
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", done);
    handle.addEventListener("pointercancel", done);
  };

  return (
    <div
      ref={scroller}
      className="grid-scroll"
      role="table"
      aria-label={props.label}
      aria-rowcount={rows.length + 2}
      tabIndex={0}
      onKeyDown={onKeyDown}
      style={{ "--cols": template, "--row-height": `${rowHeight}px` } as CSSProperties}
    >
      <div className="grid-head" role="rowgroup">
        <div className="grid-row header" role="row" aria-rowindex={1}>
          {props.onCheck && (
            <div role="columnheader" className="grid-cell head check" aria-label="Select">
              <input
                type="checkbox"
                aria-label="Select every row shown"
                checked={rows.length > 0 && rows.every((r) => props.checked?.has(r.id))}
                ref={(el) => {
                  if (el) el.indeterminate = !!props.checked?.size && !rows.every((r) => props.checked?.has(r.id));
                }}
                onChange={(e) => props.onCheck!(e.target.checked ? rows.map((r) => r.id) : [...(props.checked ?? [])], e.target.checked)}
              />
            </div>
          )}
          {columns.map((c) => {
            const sorted = query.sort?.column === c.id ? query.sort : undefined;
            return (
              <div
                key={c.id}
                role="columnheader"
                aria-label={c.label}
                aria-sort={sorted ? (sorted.descending ? "descending" : "ascending") : "none"}
                className={`grid-cell head${c.numeric ? " num" : ""}${dragging === c.id ? " dragging" : ""}`}
                draggable
                onDragStart={(e) => {
                  setDragging(c.id);
                  e.dataTransfer.setData("text/x-wasms-column", c.id);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragEnd={() => setDragging(undefined)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  const from = e.dataTransfer.getData("text/x-wasms-column");
                  if (from && from !== c.id) props.onReorder(from, c.id);
                }}
                title={c.title ?? c.label}
              >
                <button className="sort" onClick={() => onQuery({ ...query, sort: nextSort(query.sort, c.id) })}>
                  <HeadLabel text={c.label} />
                  {sorted && (sorted.descending ? <ArrowDown size={12} aria-hidden="true" /> : <ArrowUp size={12} aria-hidden="true" />)}
                </button>
                <span className="col-resize" role="separator" aria-label={`Resize ${c.label}`} onPointerDown={(e) => startResize(c, e)} />
              </div>
            );
          })}
          <div className="grid-cell head" role="columnheader" aria-label="Actions" />
        </div>
        <div className="grid-row filters" role="row" aria-rowindex={2}>
          {props.onCheck && <div role="cell" className="grid-cell filter-cell" />}
          {columns.map((c) => (
            <div key={c.id} role="cell" className="grid-cell filter-cell">
              {c.filter === "select" ? (
                <select aria-label={`Filter ${c.label}`} value={query.columns[c.id] ?? ""} onChange={(e) => onQuery({ ...query, columns: { ...query.columns, [c.id]: e.target.value } })}>
                  <option value="">All</option>
                  {(choices.get(c.id) ?? []).map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              ) : c.filter === "text" ? (
                <input aria-label={`Filter ${c.label}`} value={query.columns[c.id] ?? ""} placeholder="contains" onChange={(e) => onQuery({ ...query, columns: { ...query.columns, [c.id]: e.target.value } })} />
              ) : null}
            </div>
          ))}
          <div className="grid-cell filter-cell" role="cell" />
        </div>
      </div>
      <div className="grid-body" role="rowgroup" style={{ height: virtual.getTotalSize() }}>
        {virtual.getVirtualItems().map((item) => {
          const row = rows[item.index]!;
          return (
            <GridRow
              key={row.id}
              row={row}
              index={item.index}
              start={item.start}
              columns={columns}
              selected={row.id === selectedId}
              checked={props.onCheck ? !!props.checked?.has(row.id) : undefined}
              editing={editing?.id === row.id ? editing.column : undefined}
              editable={!!props.editable}
              handlers={stable}
            />
          );
        })}
      </div>
    </div>
  );
}

interface RowHandlers {
  select(id: string): void;
  open(id: string): void;
  click(id: string, event: ReactMouseEvent): void;
  edit(id: string, column: string): void;
  check(id: string, on: boolean): void;
  done(): void;
}

interface GridRowProps<R extends Row> {
  row: R;
  index: number;
  start: number;
  columns: Array<Column<R>>;
  selected: boolean;
  /** Undefined when the table has no checkbox column. */
  checked?: boolean;
  /** The column being edited in this row. */
  editing?: string;
  editable: boolean;
  handlers: RowHandlers;
}

/** A column's label. One too long for its column is cut in the middle, so that "Customer A" and "Customer B" stay apart. */
function HeadLabel({ text }: { text: string }) {
  const cut = Math.max(Math.ceil(text.length / 2), text.length - 5);
  return (
    <span className="head-label">
      <span className="truncate-text">{text.slice(0, cut)}</span>
      <span>{text.slice(cut)}</span>
    </span>
  );
}

/** One table row; re-renders only when its row, position, columns, selection or editing change. */
const GridRow = memo(function GridRow<R extends Row>({ row, index, start, columns, selected, checked, editing, editable, handlers }: GridRowProps<R>) {
  return (
    <div
      role="row"
      aria-rowindex={index + 3}
      aria-selected={selected}
      className={`grid-row${selected ? " selected" : ""}${checked ? " checked" : ""}`}
      style={{ transform: `translateY(${start}px)` }}
      onClick={(e) => handlers.click(row.id, e)}
      onDoubleClick={() => handlers.open(row.id)}
      onContextMenu={onObjectContextMenu(row.id)}
    >
      {checked !== undefined && (
        <div role="cell" className="grid-cell check" onClick={(e) => e.stopPropagation()}>
          <input type="checkbox" aria-label={`Select ${(row.doc as { name?: string }).name ?? row.id}`} checked={checked} onChange={(e) => handlers.check(row.id, e.target.checked)} />
        </div>
      )}
      {columns.map((c) =>
        editing === c.id && c.edit ? (
          <div key={c.id} role="cell" className="grid-cell editing" onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
            <CellEditor row={row} column={c} edit={c.edit} done={handlers.done} />
          </div>
        ) : (
          <div
            key={c.id}
            role="cell"
            className={`grid-cell${c.numeric ? " num" : ""}${c.mono ? " mono" : ""}${editable && c.edit ? " editable" : ""}`}
            title={c.render ? undefined : String(c.value(row))}
            onDoubleClick={
              editable && c.edit
                ? (e) => {
                    e.stopPropagation();
                    handlers.edit(row.id, c.id);
                  }
                : undefined
            }
          >
            {c.render ? c.render(row) : c.value(row)}
          </div>
        ),
      )}
      <div role="cell" className="grid-cell actions">
        <button
          className="icon-btn row-menu"
          aria-label="Actions"
          onClick={(e) => {
            e.stopPropagation();
            const box = e.currentTarget.getBoundingClientRect();
            openContextMenu(row.id, box.left - 200, box.bottom);
          }}
        >
          <MoreHorizontal size={14} />
        </button>
      </div>
    </div>
  );
}) as <R extends Row>(props: GridRowProps<R>) => React.ReactElement;
