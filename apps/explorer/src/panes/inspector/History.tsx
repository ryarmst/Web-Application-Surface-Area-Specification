import { useEffect, useState } from "react";
import type { RevisionInfo } from "../../backends/types";
import { Author, ChangesetButton, JsonDiff, when } from "../../components/changes";
import { useWritable } from "../../editors/fields";
import { nameOf } from "../../model/describe";
import { appHref } from "../../routing";
import { useExplorer, type LoadedApp } from "../../store/explorer";

/**
 * A document's applied revisions in a store (M5 S2): who made each, from where and why, its
 * content or its difference from the revision before, and a way to revert its changeset.
 * An Observation's history is its Interaction's.
 */
export function HistoryTab({ app, id }: { app: LoadedApp; id: string }) {
  const owner = app.graph.observation(id)?.interaction.id ?? id;
  const version = useExplorer((s) => s.changesVersion);
  const unsaved = useExplorer((s) => s.unsaved.has(owner));
  const writable = useWritable();
  const [revisions, setRevisions] = useState<RevisionInfo[]>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState<number>();
  const [mode, setMode] = useState<"diff" | "content">("diff");

  useEffect(() => {
    let live = true;
    setError(undefined);
    app.backend.history!(app.summary.slug, owner).then(
      (list) => {
        if (!live) return;
        setRevisions(list);
        setOpen((o) => (o !== undefined && list.some((r) => r.revision === o) ? o : list[0]?.revision));
      },
      (err: unknown) => live && setError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      live = false;
    };
  }, [app.backend, app.summary.slug, owner, version]);

  if (error) return <p className="v-error">{error}</p>;
  if (!revisions) return <p className="muted">Loading history…</p>;
  if (!revisions.length) return <p className="muted">{unsaved ? "Not saved yet: the first save records its first revision." : "This document has no recorded revisions."}</p>;
  const index = revisions.findIndex((r) => r.revision === open);
  const shown = revisions[index];
  // Revisions are numbered without gaps, so the one before is next in the list (or nothing, at revision 1).
  const previous = shown && revisions[index + 1]?.revision === shown.revision - 1 ? revisions[index + 1] : undefined;

  return (
    <div className="history">
      {owner !== id && <p className="muted">History of the Interaction {nameOf(app.graph, owner)}, which holds this Observation.</p>}
      {unsaved && <p className="notice">This document has unsaved changes, which are not in its history yet.</p>}
      <ol className="history-list" aria-label="Revisions">
        {revisions.map((r) => (
          <li key={r.revision} className={r.revision === open ? "on" : ""}>
            <button className="link history-row" onClick={() => setOpen(r.revision)} aria-pressed={r.revision === open}>
              <span className="mono num">r{r.revision}</span>
              <span className="mono muted">{when(r.at)}</span>
              <Author c={r} />
              {r.status === "reverted" && <span className="tag">reverted</span>}
              {r.revertOf && <span className="tag">revert</span>}
              {!r.document && <span className="tag v-error">deleted</span>}
            </button>
            {r.message && <p className="history-message">{r.message}</p>}
          </li>
        ))}
      </ol>
      {shown && (
        <section className="revision" aria-label={`Revision ${shown.revision}`}>
          <header className="revision-header">
            <h4>
              Revision {shown.revision} <span className="muted mono">{shown.changeset}</span>
            </h4>
            <div className="revision-tools">
              <div className="segmented" role="group" aria-label="Show">
                <button className={mode === "diff" ? "on" : ""} aria-pressed={mode === "diff"} onClick={() => setMode("diff")}>
                  Changes
                </button>
                <button className={mode === "content" ? "on" : ""} aria-pressed={mode === "content"} onClick={() => setMode("content")}>
                  Content
                </button>
              </div>
              <a className="btn small" href={appHref(app.summary.slug, "changes", [shown.changeset])}>
                Open changeset
              </a>
              {writable && shown.status === "applied" && app.backend.revertChangeset && (
                <ChangesetButton key={shown.changeset} action="revert" id={shown.changeset} label="Revert changeset" danger />
              )}
            </div>
          </header>
          {shown.status === "reverted" && shown.revertedBy && <p className="muted">Reverted by {shown.revertedBy}.</p>}
          {mode === "diff" ? (
            <JsonDiff before={shown.revision === 1 ? null : (previous?.document ?? null)} after={shown.document ?? null} />
          ) : shown.document ? (
            <pre className="json">{JSON.stringify(shown.document, null, 2)}</pre>
          ) : (
            <p className="muted">This revision deleted the document.</p>
          )}
        </section>
      )}
    </div>
  );
}
