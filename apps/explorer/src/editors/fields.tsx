import { CUSTOM_PROTOCOL, PROTOCOLS, type SchemaError } from "@wasms/core";
import { X } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Changeset } from "../model/edit";
import { explorerStore, useExplorer, useScope } from "../store/explorer";

/** Applies a change to the open application as one undoable edit. */
export function editWith(label: string, change: (set: Changeset) => void, store = explorerStore()): boolean {
  const state = store.getState();
  if (!state.app) return false;
  const set = new Changeset(state.app.graph);
  try {
    change(set);
  } catch (err) {
    console.error(err);
    return false;
  }
  return state.edit(label, set);
}

/** Sets one field of an object (an empty value removes the field). */
export function setField(id: string, path: Array<string | number>, value: unknown, label = `Edit ${path.join(".")}`): boolean {
  return editWith(label, (set) => set.set(id, path, value));
}

/** editWith for an editor that can also be used on a proposed version of the model (ExplorerScope). */
export function useEdit(): (label: string, change: (set: Changeset) => void) => boolean {
  const scope = useScope();
  return (label, change) => editWith(label, change, scope);
}

/** True when the open application can be changed. */
export function useWritable(): boolean {
  return useExplorer((s) => !!s.app && !s.app.backend.readOnly);
}

/** Schema errors for an object, by JSON Pointer relative to the object (Observations: inside their Interaction). */
export function useSchemaErrors(id: string): (path: string) => SchemaError[] {
  const graph = useExplorer((s) => s.app?.graph);
  const owner = graph?.observation(id)?.interaction;
  const errors = useExplorer((s) => s.schemaErrors.get(owner?.id ?? id));
  const prefix = owner ? `/observations/${owner.observations!.findIndex((o) => o.id === id)}` : "";
  return (path) => (errors ?? []).filter((e) => e.path === prefix + path || e.path.startsWith(`${prefix}${path}/`));
}

export function ErrorText({ errors }: { errors: SchemaError[] }) {
  if (!errors.length) return null;
  return (
    <span className="field-error" role="alert">
      {errors.map((e) => e.message).join("; ")}
    </span>
  );
}

/** A labelled row in a `.fields` list; shows schema errors under the control. */
export function Row({ label, children, errors = [], hint }: { label: ReactNode; children: ReactNode; errors?: SchemaError[]; hint?: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd className={errors.length ? "invalid" : undefined}>
        {children}
        {hint && <small className="muted field-hint">{hint}</small>}
        <ErrorText errors={errors} />
      </dd>
    </>
  );
}

/**
 * A text input that commits on Enter or when it loses focus, and reverts on
 * Escape, so each finished entry is one undo step rather than one per key.
 */
export function TextField({
  value,
  onCommit,
  label,
  multiline = false,
  placeholder,
  mono = false,
  options,
  disabled = false,
  type = "text",
  className = "",
}: {
  value: string | number | undefined;
  onCommit(value: string): void;
  label: string;
  multiline?: boolean;
  placeholder?: string;
  mono?: boolean;
  /** Suggestions shown while typing. */
  options?: string[];
  disabled?: boolean;
  type?: "text" | "number" | "url" | "date";
  className?: string;
}) {
  const text = value === undefined ? "" : String(value);
  const [draft, setDraft] = useState(text);
  const listId = useId();
  useEffect(() => setDraft(text), [text]);
  const commit = () => {
    if (draft !== text) onCommit(draft);
  };
  const common = {
    "aria-label": label,
    value: draft,
    placeholder,
    disabled,
    className: `${mono ? "mono " : ""}${className}`.trim() || undefined,
    onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
    onBlur: commit,
  };
  if (multiline) {
    return (
      <textarea
        {...common}
        rows={Math.min(8, Math.max(2, draft.split("\n").length))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) commit();
          else if (e.key === "Escape") setDraft(text);
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      />
    );
  }
  return (
    <>
      <input
        {...common}
        type={type}
        list={options?.length ? listId : undefined}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          else if (e.key === "Escape") setDraft(text);
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      {options?.length ? (
        <datalist id={listId}>
          {options.map((o) => (
            <option key={o} value={o} />
          ))}
        </datalist>
      ) : null}
    </>
  );
}

export type Choice = string | { value: string; label: string };

export function SelectField({
  value,
  options,
  onChange,
  label,
  empty,
  disabled = false,
}: {
  value: string | undefined;
  options: readonly Choice[];
  onChange(value: string | undefined): void;
  label: string;
  /** Label of the "not set" choice; omit when a value is required. */
  empty?: string;
  disabled?: boolean;
}) {
  const known = options.some((o) => (typeof o === "string" ? o : o.value) === value);
  return (
    <select aria-label={label} value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value || undefined)}>
      {(empty !== undefined || value === undefined) && <option value="">{empty ?? "Choose…"}</option>}
      {value !== undefined && !known && <option value={value}>{value}</option>}
      {options.map((o) => {
        const v = typeof o === "string" ? o : o.value;
        return (
          <option key={v} value={v}>
            {typeof o === "string" ? o : o.label}
          </option>
        );
      })}
    </select>
  );
}

const CUSTOM = "custom";

/**
 * The protocol of an Interface: a registered one (registry/protocols.json), or a custom
 * name that starts with x-. `live` passes on every keystroke, for a dialog that checks the
 * name itself. Otherwise a custom name is passed on at Enter or when the input loses focus,
 * if it is well-formed, and the input goes back to the current name if it is not.
 */
export function ProtocolField({ value, onChange, live = false }: { value: string; onChange(value: string): void; live?: boolean }) {
  const registered = (PROTOCOLS as readonly string[]).includes(value);
  const [chosen, setChosen] = useState(false);
  const name = registered ? "" : value;
  const [draft, setDraft] = useState(name);
  useEffect(() => setDraft(name), [name]);
  const commit = () => {
    if (!CUSTOM_PROTOCOL.test(draft)) setDraft(name);
    else if (draft !== name) onChange(draft);
  };
  return (
    <>
      <SelectField
        label="Protocol"
        value={chosen || !registered ? CUSTOM : value}
        options={[...PROTOCOLS, { value: CUSTOM, label: "Custom (x-…)" }]}
        onChange={(v) => {
          setChosen(v === CUSTOM);
          if (v === CUSTOM) live && onChange("x-");
          else if (v) onChange(v);
        }}
      />
      {(chosen || !registered) && (
        <input
          aria-label="Custom name"
          className="mono"
          placeholder="x-grpc"
          value={live ? name : draft}
          onChange={(e) => (live ? onChange(e.target.value.trim()) : setDraft(e.target.value.trim()))}
          onBlur={live ? undefined : commit}
          onKeyDown={(e) => !live && e.key === "Enter" && commit()}
        />
      )}
    </>
  );
}

/**
 * A choice from a list that ADR 0037 opened: a listed value, or a custom name that starts
 * with x-. A custom name is passed on at Enter or when the input loses focus, if it is
 * well-formed, and the input goes back to the current name if it is not.
 */
export function OpenSelectField({ label, value, options, onChange, placeholder = "x-…" }: { label: string; value: string; options: readonly string[]; onChange(value: string): void; placeholder?: string }) {
  const listed = options.includes(value);
  const [chosen, setChosen] = useState(false);
  const name = listed ? "" : value;
  const [draft, setDraft] = useState(name);
  useEffect(() => setDraft(name), [name]);
  const commit = () => {
    if (!CUSTOM_PROTOCOL.test(draft)) setDraft(name);
    else if (draft !== name) onChange(draft);
  };
  return (
    <>
      <SelectField
        label={label}
        value={chosen || !listed ? CUSTOM : value}
        options={[...options, { value: CUSTOM, label: "Custom (x-…)" }]}
        onChange={(v) => {
          setChosen(v === CUSTOM);
          if (v && v !== CUSTOM && v !== value) onChange(v);
        }}
      />
      {(chosen || !listed) && (
        <input aria-label={`${label} custom name`} className="mono" placeholder={placeholder} value={draft} onChange={(e) => setDraft(e.target.value.trim())} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />
      )}
    </>
  );
}

export function CheckField({ checked, onChange, label, disabled = false }: { checked: boolean; onChange(value: boolean): void; label: string; disabled?: boolean }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

/** Free-form labels as removable chips. */
export function TagsField({ value, onChange, label, suggestions = [] }: { value: string[]; onChange(tags: string[]): void; label: string; suggestions?: string[] }) {
  const [draft, setDraft] = useState("");
  const listId = useId();
  const add = () => {
    const tags = draft
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    setDraft("");
    const next = [...new Set([...value, ...tags])];
    if (next.length !== value.length) onChange(next);
  };
  return (
    <div className="tags-field">
      {value.map((t) => (
        <span key={t} className="tag removable">
          {t}
          <button className="icon-btn tiny" aria-label={`Remove ${t}`} onClick={() => onChange(value.filter((x) => x !== t))}>
            <X size={10} />
          </button>
        </span>
      ))}
      <input
        aria-label={label}
        placeholder="Add…"
        value={draft}
        list={listId}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft && add()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            add();
          } else if (e.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1));
        }}
      />
      <datalist id={listId}>
        {suggestions
          .filter((s) => !value.includes(s))
          .map((s) => (
            <option key={s} value={s} />
          ))}
      </datalist>
    </div>
  );
}
