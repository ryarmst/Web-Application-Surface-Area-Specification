import type { Graph, ObjectType } from "@wasms/core";
import { Trash2, X } from "lucide-react";
import { useState } from "react";
import { notify } from "../../actions/notice";
import { Menu } from "../../components/Menu";
import { TYPE_META } from "../../design/objectTypes";
import { openDelete } from "../../dialogs/lazy";
import { editWith } from "../../editors/fields";
import { groupsOf, NAVIGABLE, REVIEW, SAFETY } from "../../model/vocab";
import type { Doc } from "../../model/edit";


/**
 * Bulk actions on the ticked rows (plan 4.3): review status, group, tags,
 * safety, fuzzing, provenance verification and delete. Each is one undoable edit.
 */
export function BulkBar({ graph, type, ids, hidden = 0, onClear }: { graph: Graph; type: ObjectType; ids: string[]; hidden?: number; onClear(): void }) {
  const [input, setInput] = useState<"group" | "tag">();
  const [text, setText] = useState("");
  const noun = ids.length === 1 ? TYPE_META[type].label : TYPE_META[type].plural;
  const apply = (label: string, change: (doc: Doc) => void) => {
    if (editWith(`${label} on ${ids.length} ${noun}`, (set) => ids.forEach((id) => set.update(id, change)))) notify(`${label}: ${ids.length} ${noun}`);
  };
  const setKey = (key: string, value: unknown) => (doc: Doc) => {
    if (value === undefined) delete doc[key];
    else doc[key] = value;
  };
  const groups = groupsOf(graph);
  const submit = () => {
    const value = text.trim();
    if (!value) return;
    if (input === "group") apply(`Set group ${value}`, setKey("group", value));
    else apply(`Add tag ${value}`, (doc) => (doc.tags = [...new Set([...((doc.tags as string[] | undefined) ?? []), value])]));
    setInput(undefined);
    setText("");
  };
  return (
    <div className="bulk-bar" role="toolbar" aria-label="Bulk actions">
      <strong>
        {ids.length} {noun} selected
      </strong>
      {hidden > 0 && <span className="muted">({hidden} more hidden by the filter, left out)</span>}
      {NAVIGABLE.has(type) && <Menu label="Review" items={REVIEW.map((r) => ({ label: r, onSelect: () => apply(`Set review ${r}`, setKey("reviewStatus", r)) }))} />}
      {type === "interaction" && (
        <>
          <Menu label="Safety" items={SAFETY.map((v) => ({ label: v, onSelect: () => apply(`Set safety ${v}`, setKey("safety", v)) }))} />
          <Menu
            label="Fuzzing"
            items={[
              { label: "Do not fuzz", onSelect: () => apply("Exclude from fuzzing", setKey("doNotFuzz", true)) },
              { label: "Allow fuzzing", onSelect: () => apply("Allow fuzzing", setKey("doNotFuzz", undefined)) },
            ]}
          />
        </>
      )}
      {input ? (
        <span className="inline">
          <input
            autoFocus
            aria-label={input === "group" ? "Group" : "Tag"}
            placeholder={input === "group" ? "Group" : "Tag"}
            list={input === "group" ? "bulk-groups" : undefined}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
              else if (e.key === "Escape") setInput(undefined);
              e.stopPropagation();
            }}
          />
          <datalist id="bulk-groups">
            {groups.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
          <button className="btn small primary" onClick={submit}>
            Apply
          </button>
        </span>
      ) : (
        <>
          {NAVIGABLE.has(type) && (
            <button className="btn small" onClick={() => setInput("group")}>
              Group…
            </button>
          )}
          <button className="btn small" onClick={() => setInput("tag")}>
            Add tag…
          </button>
        </>
      )}
      <button className="btn small" onClick={() => apply("Mark verified", (doc) => doc.provenance && ((doc.provenance as Doc).verified = true))}>
        Mark verified
      </button>
      <button className="btn small danger" onClick={() => openDelete(ids)}>
        <Trash2 size={12} /> Delete…
      </button>
      <span className="spacer" />
      <button className="icon-btn" aria-label="Clear selection" title="Clear selection (Esc)" onClick={onClear}>
        <X size={14} />
      </button>
    </div>
  );
}
