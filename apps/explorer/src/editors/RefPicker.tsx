import { typeOfId, type Graph, type Interaction, type ObjectType } from "@wasms/core";
import { Pencil, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { ObjectLink, TypeIcon } from "../components/objects";
import { TYPE_META } from "../design/objectTypes";
import { interactionSummary, nameOf } from "../model/describe";
import { useExplorer } from "../store/explorer";

interface Candidate {
  id: string;
  name: string;
  detail: string;
  text: string;
}

/** Objects of the given types, searchable by name, path, operation or id. */
function candidates(graph: Graph, types: ObjectType[]): Candidate[] {
  const out: Candidate[] = [];
  for (const type of types) {
    if (type === "observation") {
      for (const [id, { observation, interaction }] of graph.observations) {
        const name = nameOf(graph, id);
        const detail = `${interactionSummary(interaction)} · ${nameOf(graph, observation.stateRef)}`;
        out.push({ id, name, detail, text: `${name} ${detail} ${id}`.toLowerCase() });
      }
      continue;
    }
    for (const doc of graph.all(type)) {
      const id = doc.id;
      const name = nameOf(graph, id);
      const detail = type === "interaction" ? interactionSummary(doc as Interaction) : TYPE_META[type].label;
      out.push({ id, name, detail, text: `${name} ${detail} ${id}`.toLowerCase() });
    }
  }
  return out;
}

/** A search box that lists matching objects; nobody types a ULID (plan 6.1). */
export function RefSearch({
  types,
  onPick,
  label,
  exclude = [],
  autoFocus = false,
  onCancel,
  placeholder,
}: {
  types: ObjectType[];
  onPick(id: string): void;
  label: string;
  exclude?: string[];
  autoFocus?: boolean;
  onCancel?(): void;
  placeholder?: string;
}) {
  const graph = useExplorer((s) => s.app?.graph);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(autoFocus);
  const [index, setIndex] = useState(0);
  const listId = useId();
  const all = useMemo(() => (graph ? candidates(graph, types) : []), [graph, types.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const q = query.trim().toLowerCase();
  const matches = all.filter((c) => !exclude.includes(c.id) && (!q || c.text.includes(q))).slice(0, 40);
  const pick = (c: Candidate | undefined) => {
    if (!c) return;
    onPick(c.id);
    setQuery("");
    setOpen(false);
  };
  return (
    <div className="ref-search">
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && matches[index] ? `${listId}-${index}` : undefined}
        autoFocus={autoFocus}
        placeholder={placeholder ?? `Find ${types.map((t) => TYPE_META[t].label).join(" or ")}…`}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setIndex(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") setIndex((i) => Math.min(matches.length - 1, i + 1));
          else if (e.key === "ArrowUp") setIndex((i) => Math.max(0, i - 1));
          else if (e.key === "Enter") pick(matches[index]);
          else if (e.key === "Escape") {
            setOpen(false);
            onCancel?.();
          } else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      {open && (
        <ul className="ref-options" id={listId} role="listbox" aria-label={label}>
          {matches.length === 0 && <li className="muted empty">No matches</li>}
          {matches.map((c, i) => (
            <li
              key={c.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === index}
              className={i === index ? "active" : undefined}
              onPointerDown={(e) => {
                e.preventDefault();
                pick(c);
              }}
              onPointerMove={() => setIndex(i)}
            >
              <TypeIcon id={c.id} />
              <span className="name">{c.name}</span>
              <span className="muted mono detail">{c.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One reference: shows the object, with change and clear buttons. */
export function RefPicker({
  types,
  value,
  onChange,
  label,
  required = false,
}: {
  types: ObjectType[];
  value: string | undefined;
  onChange(id: string | undefined): void;
  label: string;
  required?: boolean;
}) {
  const graph = useExplorer((s) => s.app?.graph);
  const [editing, setEditing] = useState(false);
  if (!graph) return null;
  if (!value || editing) {
    return (
      <RefSearch
        types={types}
        label={label}
        autoFocus={editing}
        onCancel={() => setEditing(false)}
        onPick={(id) => {
          setEditing(false);
          onChange(id);
        }}
      />
    );
  }
  return (
    <span className="ref-value">
      <ObjectLink graph={graph} id={value} />
      <button className="icon-btn tiny" aria-label={`Change ${label}`} title="Change" onClick={() => setEditing(true)}>
        <Pencil size={11} />
      </button>
      {!required && (
        <button className="icon-btn tiny" aria-label={`Clear ${label}`} title="Clear" onClick={() => onChange(undefined)}>
          <X size={11} />
        </button>
      )}
    </span>
  );
}

/** A list of references (roleRefs, targetRefs…): removable chips and a search box to add more. */
export function RefListPicker({ types, value, onChange, label, exclude = [] }: { types: ObjectType[]; value: string[]; onChange(ids: string[]): void; label: string; /** Objects that are not offered. */ exclude?: string[] }) {
  const graph = useExplorer((s) => s.app?.graph);
  if (!graph) return null;
  return (
    <div className="ref-list">
      {value.map((id) => (
        <span key={id} className="ref-chip">
          <ObjectLink graph={graph} id={id} />
          <button className="icon-btn tiny" aria-label={`Remove ${nameOf(graph, id)}`} onClick={() => onChange(value.filter((x) => x !== id))}>
            <X size={10} />
          </button>
        </span>
      ))}
      <RefSearch types={types} label={label} exclude={[...value, ...exclude]} placeholder="Add…" onPick={(id) => onChange([...value, id])} />
    </div>
  );
}

/** The types a reference field accepts, from the id it holds. */
export const typesFor = (id: string | undefined): ObjectType[] => {
  const t = id ? typeOfId(id) : undefined;
  return t ? [t] : [];
};
