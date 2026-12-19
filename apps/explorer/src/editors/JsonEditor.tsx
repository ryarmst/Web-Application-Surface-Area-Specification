import { schemaUrl, validateAgainst, validateDocument, type SchemaError } from "@wasms/core";
import { useEffect, useRef, useState } from "react";
import { objectOf } from "../model/describe";
import { useExplorer } from "../store/explorer";
import { editWith } from "./fields";
import { onFlush } from "./flush";

/** Schema errors for an object's JSON: stored documents against their own schema, Observations against observation.json. */
export function schemaProblems(id: string, value: unknown): SchemaError[] {
  if (id.startsWith("obs_")) return validateAgainst(schemaUrl("core/observation.json"), value).errors;
  return validateDocument(value).errors;
}

/** Replaces an object with new JSON as one edit. Its id cannot change here. */
export function replaceObject(id: string, next: Record<string, unknown>): boolean {
  return editWith("Edit JSON", (set) => {
    const target = set.object(id);
    for (const key of Object.keys(target)) delete target[key];
    Object.assign(target, next);
  });
}

/**
 * The raw JSON of an object in CodeMirror (plan D4, 6.1): the fallback for
 * anything the forms do not cover, including `x-` extensions. Schema errors
 * are marked where they occur while typing; the change is applied with
 * Ctrl+Enter or on leaving the editor, as one undo step.
 */
export function JsonEditor({ id, readOnly = false }: { id: string; readOnly?: boolean }) {
  const graph = useExplorer((s) => s.app?.graph);
  const value = graph ? objectOf(graph, id) : undefined;
  const text = JSON.stringify(value ?? {}, null, 2);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<{ setText(text: string): void; view: { destroy(): void } }>(undefined);
  const draft = useRef(text);
  const [status, setStatus] = useState<{ dirty: boolean; error?: string }>({ dirty: false });
  const latest = useRef({ id, text });
  latest.current = { id, text };
  // The object as it was when the editor last loaded it: a draft begun from it must not
  // replace changes made since in the form, the Inspector or another window.
  const base = useRef(text);

  const commit = () => {
    const current = latest.current;
    if (draft.current === current.text) return;
    if (current.text !== base.current)
      return setStatus({ dirty: true, error: "This object was changed elsewhere after you began editing here. Copy what you need, then Revert to load the current version." });
    let parsed: unknown;
    try {
      parsed = JSON.parse(draft.current);
    } catch (err) {
      setStatus({ dirty: true, error: `Not valid JSON: ${(err as Error).message}` });
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return setStatus({ dirty: true, error: "The document must be a JSON object." });
    if ((parsed as { id?: unknown }).id !== current.id) return setStatus({ dirty: true, error: `The id must stay ${current.id}. Create a new object instead.` });
    replaceObject(current.id, parsed as Record<string, unknown>);
    setStatus({ dirty: false });
  };

  useEffect(() => onFlush(() => commit()), []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (readOnly) return;
    let disposed = false;
    void import("./codemirror").then(({ createJsonEditor }) => {
      if (disposed || !host.current) return;
      editor.current = createJsonEditor(host.current, {
        doc: draft.current,
        onChange: (t) => {
          draft.current = t;
          setStatus((s) => (s.dirty === (t !== latest.current.text) && !s.error ? s : { dirty: t !== latest.current.text }));
        },
        onCommit: commit,
        problems: (t) => {
          try {
            return schemaProblems(latest.current.id, JSON.parse(t)).map((e) => ({ pointer: e.path, message: e.message }));
          } catch {
            return [];
          }
        },
      });
    });
    return () => {
      disposed = true;
      editor.current?.view.destroy();
      editor.current = undefined;
    };
  }, [readOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  // Follow changes made elsewhere (a form field, undo) unless there are unapplied edits here.
  useEffect(() => {
    if (!status.dirty) base.current = text;
    if (draft.current !== text && !status.dirty) {
      draft.current = text;
      editor.current?.setText(text);
    } else if (draft.current === text && status.dirty) {
      base.current = text;
      setStatus({ dirty: false });
    }
  }, [text, id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (readOnly) return <pre className="json">{text}</pre>;
  return (
    <div className="json-editor">
      <div className="json-editor-bar">
        <span className={status.error ? "v-error" : "muted"} role={status.error ? "alert" : undefined}>
          {status.error ?? (status.dirty ? "Unapplied changes · Ctrl+Enter to apply" : "Edits apply with Ctrl+Enter or when you leave the editor")}
        </span>
        <span className="spacer" />
        <button className="btn small" disabled={!status.dirty} onClick={() => {
            draft.current = latest.current.text;
            base.current = latest.current.text;
            editor.current?.setText(latest.current.text);
            setStatus({ dirty: false });
          }}
        >
          Revert
        </button>
        <button className="btn small primary" disabled={!status.dirty} onClick={commit}>
          Apply
        </button>
      </div>
      <div className="cm-host" ref={host} aria-label="JSON" data-testid="json-editor" />
    </div>
  );
}
