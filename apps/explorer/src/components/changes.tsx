import { useMemo, useState, type ReactNode } from "react";
import type { ChangesetInfo, ConflictInfo, Decision } from "../backends/types";
import { diffLines, diffStat, documentLines, hunks } from "../model/diff";
import type { ChangesetAction } from "../store/changesets";
import { resolveChangeset } from "../store/changesets";
import { useExplorer } from "../store/explorer";
import { nameOf } from "../model/describe";

/** "2026-12-20 19:20" from an ISO time. */
export const when = (at: string) => at.slice(0, 16).replace("T", " ");

/** Who made a change: the actor, the tool, then the source. */
export function Author({ c }: { c: Pick<ChangesetInfo, "source" | "actor" | "tool"> }) {
  return (
    <span className="change-author">
      <span className={`tag source-${c.source}`}>{c.source}</span>
      {c.actor && <span>{c.actor}</span>}
      {c.tool && <span className="muted mono">{c.tool}</span>}
    </span>
  );
}

/** A unified diff of two documents' JSON; null is an absent document. */
export function JsonDiff({ before, after }: { before: unknown; after: unknown }) {
  const lines = useMemo(() => diffLines(documentLines(before), documentLines(after)), [before, after]);
  const groups = useMemo(() => hunks(lines), [lines]);
  const { added, removed } = diffStat(lines);
  if (!added && !removed) return <p className="muted">No differences.</p>;
  return (
    <div className="json-diff" aria-label="Differences">
      <p className="diff-stat mono">
        <span className="diff-add">+{added}</span> <span className="diff-remove">−{removed}</span>
      </p>
      {groups.map((h, i) => (
        <div key={i} className="diff-hunk">
          {h.skipped > 0 && <div className="diff-skip muted">⋯ {h.skipped} unchanged {h.skipped === 1 ? "line" : "lines"}</div>}
          <pre className="mono">
            {h.lines.map((l, k) => (
              <div key={k} className={`diff-line diff-${l.op}`}>
                <span className="diff-sign" aria-hidden="true">
                  {l.op === "add" ? "+" : l.op === "remove" ? "−" : " "}
                </span>
                {l.text}
              </div>
            ))}
          </pre>
        </div>
      ))}
    </div>
  );
}

/**
 * A button that accepts, rejects or reverts a changeset. When accepting or reverting would
 * overwrite later changes, it lists them and offers to go ahead anyway.
 * With a `decision` it settles only the parts of the changeset that this names.
 */
export function ChangesetButton({ action, id, label, primary, danger, decision, disabled, onDone }: { action: ChangesetAction; id: string; label: string; primary?: boolean; danger?: boolean; decision?: Decision; disabled?: string; onDone?: () => void }) {
  const graph = useExplorer((s) => s.app?.graph);
  const [busy, setBusy] = useState(false);
  const [conflicts, setConflicts] = useState<ConflictInfo[]>();
  const [error, setError] = useState<string>();
  const run = async (force: boolean) => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await resolveChangeset(action, id, force, decision);
      if (result.conflicts.length && !result.changeset && !force) setConflicts(result.conflicts);
      else {
        setConflicts(undefined);
        onDone?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  let note: ReactNode = null;
  if (conflicts)
    note = (
      <div className="notice error conflict-note" role="alert">
        <p>
          {conflicts.length === 1 ? "A document has" : `${conflicts.length} documents have`} changed since this changeset was made. {action === "accept" ? "Accepting" : "Reverting"} it would overwrite{" "}
          {conflicts.length === 1 ? "that change" : "those changes"}:
        </p>
        <ul>
          {conflicts.map((c) => (
            <li key={c.id}>
              {graph?.has(c.id) ? nameOf(graph, c.id) : <span className="mono">{c.id}</span>} <span className="muted mono">revision {c.expected} → {c.current}</span>
            </li>
          ))}
        </ul>
        <button className="btn small danger" disabled={busy} onClick={() => void run(true)}>
          {action === "accept" ? "Accept anyway" : "Revert anyway"}
        </button>{" "}
        <button className="btn small" disabled={busy} onClick={() => setConflicts(undefined)}>
          Cancel
        </button>
      </div>
    );
  return (
    <>
      <button className={`btn small${primary ? " primary" : ""}${danger ? " danger" : ""}`} disabled={busy || !!disabled} title={disabled} onClick={() => void run(false)}>
        {label}
      </button>
      {note}
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
