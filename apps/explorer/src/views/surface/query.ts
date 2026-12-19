import type { Column, Row } from "./columns";

export interface TableQuery {
  /** Matches any visible column's text. */
  text: string;
  /** Column id → exact value (`select` filters) or substring (`text` filters). */
  columns: Record<string, string>;
  sort?: { column: string; descending: boolean };
}

export const EMPTY_QUERY: TableQuery = { text: "", columns: {} };

/**
 * Filters and sorts rows. Column filters and sorting use every column, so a
 * saved filter still applies when its column is hidden; free text searches
 * the visible columns (`textColumns`, all columns when omitted). Sorting is
 * stable, numeric-aware, and puts empty values last.
 */
export function applyQuery<R extends Row>(rows: R[], columns: Array<Column<R>>, query: TableQuery, textColumns: Array<Column<R>> = columns): R[] {
  const byId = new Map(columns.map((c) => [c.id, c]));
  const text = query.text.trim().toLowerCase();
  const active = Object.entries(query.columns).filter(([id, v]) => v !== "" && byId.has(id));
  let out = rows.filter((row) => {
    for (const [id, wanted] of active) {
      const column = byId.get(id)!;
      const value = String(column.value(row));
      if (column.filter === "text" ? !value.toLowerCase().includes(wanted.toLowerCase()) : value !== wanted) return false;
    }
    return !text || textColumns.some((c) => String(c.value(row)).toLowerCase().includes(text));
  });
  const sortColumn = query.sort && byId.get(query.sort.column);
  if (sortColumn) {
    const dir = query.sort!.descending ? -1 : 1;
    const keyed = out.map((row, i) => ({ row, i, v: sortColumn.value(row) }));
    keyed.sort((a, b) => {
      const empty = Number(a.v === "") - Number(b.v === "");
      if (empty) return empty;
      const c = typeof a.v === "number" && typeof b.v === "number" ? a.v - b.v : String(a.v).localeCompare(String(b.v), undefined, { numeric: true });
      return c * dir || a.i - b.i;
    });
    out = keyed.map((k) => k.row);
  }
  return out;
}

/** Distinct values of a column, for its select filter. */
export function distinctValues<R extends Row>(rows: R[], column: Column<R>): string[] {
  return [...new Set(rows.map((r) => String(column.value(r))))].filter((v) => v !== "").sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** Next sort for a header click: ascending, descending, then none. */
export function nextSort(current: TableQuery["sort"], column: string): TableQuery["sort"] {
  if (current?.column !== column) return { column, descending: false };
  return current.descending ? undefined : { column, descending: true };
}
