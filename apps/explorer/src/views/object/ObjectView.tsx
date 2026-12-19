import { typeOfId, type Graph } from "@wasms/core";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { editableCopy } from "../../actions/commands";
import { EmptyState, TypeIcon } from "../../components/objects";
import { TYPE_META } from "../../design/objectTypes";
import { openDelete } from "../../dialogs/lazy";
import { JsonEditor } from "../../editors/JsonEditor";
import { ObjectForm } from "../../editors/ObjectForm";
import { useWritable } from "../../editors/fields";
import { nameOf } from "../../model/describe";
import { Inspector } from "../../panes/inspector/Inspector";
import { explorerStore, useExplorer } from "../../store/explorer";

type Mode = "form" | "json" | "both";
const MODE_KEY = "wasms-explorer-editor-mode";

/**
 * The expanded editor (plan 4.4): purpose-built fields for deep structural
 * edits (parameters, nested Shapes, Observations, Criteria, Workflow steps)
 * beside the full JSON in CodeMirror. Both edit the same object; every change
 * is an undoable step and is checked against the schema as it is made.
 */
export default function ObjectView({ graph, id }: { graph: Graph; id?: string }) {
  const writable = useWritable();
  const unsaved = useExplorer((s) => s.unsaved);
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem(MODE_KEY) as Mode | null) ?? "form");
  if (!id) return <EmptyState>Select an object to open it here.</EmptyState>;
  if (!graph.has(id)) return <EmptyState>{id} is not in this application.</EmptyState>;
  if (!writable) {
    return (
      <section className="view object-view" aria-label="Object">
        <div className="read-only-banner">
          <span>This application is read-only.</span>
          {explorerStore().getState().workspace.writable && (
            <button className="btn small" onClick={() => void editableCopy()}>
              Edit a copy
            </button>
          )}
        </div>
        <Inspector id={id} expanded />
      </section>
    );
  }
  const type = typeOfId(id)!;
  const choose = (m: Mode) => {
    setMode(m);
    localStorage.setItem(MODE_KEY, m);
  };
  const owner = graph.observation(id)?.interaction.id ?? id;
  return (
    <section className="view object-view editing" aria-label="Object">
      <header className="view-header object-header">
        <TypeIcon id={id} size={16} />
        <h1>
          {nameOf(graph, id)}
          {unsaved.has(owner) && <span className="unsaved-dot" title="Unsaved changes" aria-label="Unsaved changes" />}
        </h1>
        <span className="muted">{TYPE_META[type].label}</span>
        <span className="mono muted id">{id}</span>
        <span className="spacer" />
        <div className="segmented" role="group" aria-label="Editor layout">
          {(["form", "both", "json"] as const).map((m) => (
            <button key={m} className={mode === m ? "on" : ""} aria-pressed={mode === m} onClick={() => choose(m)}>
              {m === "form" ? "Form" : m === "json" ? "JSON" : "Both"}
            </button>
          ))}
        </div>
        {type !== "application" && (
          <button className="icon-btn" aria-label="Delete" title="Delete…" onClick={() => openDelete([id])}>
            <Trash2 size={14} />
          </button>
        )}
      </header>
      <div className={`object-body mode-${mode}`}>
        {mode !== "json" && (
          <div className="object-form-pane" aria-label="Form">
            {/* Keyed so per-object state (the tester's exchange, open sections) starts afresh for each object. */}
            <ObjectForm key={id} id={id} />
          </div>
        )}
        {mode !== "form" && (
          <div className="object-json-pane">
            <JsonEditor key={id} id={id} />
          </div>
        )}
      </div>
    </section>
  );
}
