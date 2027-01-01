import { useEffect, useId, useRef, useState } from "react";
import type { CellEdit, Column, Row } from "./columns";

/**
 * An in-cell editor (plan 4.3): a select applies as soon as a value is chosen;
 * text applies on Enter or leaving the cell, and Escape cancels.
 */
export function CellEditor<R extends Row>({ row, column, edit, done }: { row: R; column: Column<R>; edit: CellEdit<R>; done(): void }) {
  const initial = edit.raw(row) ?? "";
  const [draft, setDraft] = useState(initial);
  const listId = useId();
  const finished = useRef(false);
  const ref = useRef<HTMLInputElement & HTMLSelectElement>(null);
  useEffect(() => {
    ref.current?.focus();
    if (ref.current instanceof HTMLInputElement) ref.current.select();
  }, []);
  const finish = (value: string | undefined, apply: boolean) => {
    if (finished.current) return;
    finished.current = true;
    if (apply && (value ?? "") !== initial) edit.commit(row, value || undefined);
    done();
    // Back to the grid, so arrow keys keep working.
    (document.querySelector(".grid-scroll") as HTMLElement | null)?.focus();
  };
  const options = edit.options?.(row) ?? [];
  if (edit.kind === "select") {
    return (
      <select
        ref={ref}
        aria-label={`Edit ${column.label}`}
        value={draft}
        onChange={(e) => finish(e.target.value, true)}
        onBlur={() => finish(draft, false)}
        onKeyDown={(e) => {
          if (e.key === "Escape") finish(draft, false);
          // Keys with Ctrl or Cmd, such as Save, are for the page.
          if (!e.ctrlKey && !e.metaKey) e.stopPropagation();
        }}
      >
        <option value="">{edit.empty ?? "not set"}</option>
        {initial && !options.includes(initial) && <option value={initial}>{initial}</option>}
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  }
  return (
    <>
      <input
        ref={ref}
        aria-label={`Edit ${column.label}`}
        value={draft}
        list={options.length ? listId : undefined}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => finish(draft, true)}
        onKeyDown={(e) => {
          if (e.key === "Enter") finish(draft, true);
          else if (e.key === "Escape") finish(draft, false);
          // Keys with Ctrl or Cmd, such as Save, are for the page.
          if (!e.ctrlKey && !e.metaKey) e.stopPropagation();
        }}
      />
      {options.length > 0 && (
        <datalist id={listId}>
          {options.map((o) => (
            <option key={o} value={o} />
          ))}
        </datalist>
      )}
    </>
  );
}
