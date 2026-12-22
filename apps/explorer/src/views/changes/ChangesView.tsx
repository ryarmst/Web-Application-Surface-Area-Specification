import { typeOfId } from "@wasms/core";
import { useEffect, useState } from "react";
import type { ChangeDetail, ChangesetInfo } from "../../backends/types";
import { Author, ChangesetButton, JsonDiff, when } from "../../components/changes";
import { EmptyState, ObjectLink } from "../../components/objects";
import { TYPE_META } from "../../design/objectTypes";
import { useWritable } from "../../editors/fields";
import { appHref, navigate } from "../../routing";
import { useExplorer } from "../../store/explorer";

type Filter = "pending" | "all";

/**
 * The changeset review queue of a store-backed application (M5 S2, left over from M7):
 * changesets created as pending (`wasms import --pending`, and later LLM writes) wait here.
 * Each shows its documents as diffs against what its author saw; accepting one whose
 * documents changed since is refused with the conflicts until forced. With "All", every
 * changeset is listed and applied ones can be reverted.
 */
export default function ChangesView({ slug, changeset, status, sel }: { slug: string; changeset?: string; status?: string; sel?: string }) {
  const app = useExplorer((s) => s.app);
  const version = useExplorer((s) => s.changesVersion);
  // Opened on one changeset (from a document's history), the list shows every status.
  const filter: Filter = status === "all" || status === "pending" ? status : changeset ? "all" : "pending";
  const [list, setList] = useState<ChangesetInfo[]>();
  const [error, setError] = useState<string>();
  const backend = app?.backend;

  useEffect(() => {
    if (!backend?.listChangesets) return;
    let live = true;
    backend.listChangesets(slug, filter === "pending" ? "pending" : undefined).then(
      (l) => {
        if (!live) return;
        setList(l);
        setError(undefined);
      },
      (err: unknown) => live && setError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      live = false;
    };
  }, [backend, slug, filter, version]);

  if (!backend?.listChangesets) return <EmptyState>Only applications in a store record changesets. Serve one with wasms serve --store.</EmptyState>;
  const go = (id: string | undefined, f: Filter = filter) => navigate(appHref(slug, "changes", id ? [id] : [], { status: f, sel }), { replace: true });
  const shown = changeset ?? list?.[0]?.id;

  return (
    <section className="changes-view" aria-label="Changes">
      <header className="changes-toolbar">
        <h2>Changes</h2>
        <div className="segmented" role="group" aria-label="Show">
          <button className={filter === "pending" ? "on" : ""} aria-pressed={filter === "pending"} onClick={() => go(undefined, "pending")}>
            Waiting for review
          </button>
          <button className={filter === "all" ? "on" : ""} aria-pressed={filter === "all"} onClick={() => go(changeset, "all")}>
            All
          </button>
        </div>
        <span className="muted">Saves in the explorer are applied at once; changesets made as pending wait here until accepted or rejected.</span>
      </header>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      <div className="changes-body">
        <div className="changes-list">
          {!list ? (
            <p className="muted">Loading changesets…</p>
          ) : !list.length ? (
            <p className="muted">{filter === "pending" ? "Nothing is waiting for review." : "No changesets."}</p>
          ) : (
            <table className="data-table changes-table">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">By</th>
                  <th scope="col">Message</th>
                  <th scope="col" className="num">
                    Documents
                  </th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {list.map((c) => (
                  <tr key={c.id} data-changeset={c.id} className={c.id === shown ? "selected" : ""} onClick={() => go(c.id)}>
                    <td className="mono muted">{when(c.at)}</td>
                    <td>
                      <Author c={c} />
                    </td>
                    <td>
                      <button className="link" onClick={() => go(c.id)}>
                        {c.message || <span className="muted">{c.id}</span>}
                      </button>
                    </td>
                    <td className="num mono">{c.counts.put + c.counts.deleted}</td>
                    <td>
                      <span className={`tag status-${c.status}`}>{c.status}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {shown && <ChangesetDetail key={shown} slug={slug} id={shown} version={version} onGone={() => go(undefined)} />}
      </div>
    </section>
  );
}

function ChangesetDetail({ slug, id, version, onGone }: { slug: string; id: string; version: number; onGone: () => void }) {
  const app = useExplorer((s) => s.app)!;
  const writable = useWritable();
  const [detail, setDetail] = useState<{ changeset: ChangesetInfo; changes: ChangeDetail[] }>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    app.backend.getChangeset!(slug, id).then(
      (d) => live && setDetail(d),
      (err: unknown) => live && setError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      live = false;
    };
  }, [app.backend, slug, id, version]);
  if (error) return <p className="v-error changeset-detail">{error}</p>;
  if (!detail) return <p className="muted changeset-detail">Loading {id}…</p>;
  const { changeset: c, changes } = detail;
  const pending = c.status === "pending";
  const conflicts = pending ? changes.filter((ch) => ch.currentRevision !== ch.baseRevision) : [];
  return (
    <article className="changeset-detail" aria-label={`Changeset ${c.id}`}>
      <header>
        <h3>
          {c.message || "Changeset"} <span className={`tag status-${c.status}`}>{c.status}</span>
        </h3>
        <p className="changeset-meta">
          <span className="mono">{c.id}</span> · <span className="mono muted">{when(c.at)}</span> · <Author c={c} />
        </p>
        {c.revertOf && (
          <p className="muted">
            Reverts <a href={appHref(slug, "changes", [c.revertOf], { status: "all" })}>{c.revertOf}</a>.
          </p>
        )}
        {c.revertedBy && (
          <p className="muted">
            Reverted by <a href={appHref(slug, "changes", [c.revertedBy], { status: "all" })}>{c.revertedBy}</a>.
          </p>
        )}
        {writable && (
          <div className="changeset-actions">
            {pending && <ChangesetButton action="accept" id={c.id} label="Accept" primary />}
            {pending && <ChangesetButton action="reject" id={c.id} label="Reject" danger onDone={onGone} />}
            {c.status === "applied" && <ChangesetButton action="revert" id={c.id} label="Revert" danger />}
          </div>
        )}
        {conflicts.length > 0 && (
          <p className="notice error">
            {conflicts.length === 1 ? "1 document has" : `${conflicts.length} documents have`} changed since this changeset was made; accepting it would overwrite {conflicts.length === 1 ? "that change" : "those changes"}.
          </p>
        )}
      </header>
      <ul className="change-list" aria-label="Documents">
        {changes.map((ch) => (
          <ChangeItem key={ch.id} change={ch} pending={pending} open={changes.length <= 3} />
        ))}
      </ul>
    </article>
  );
}

function ChangeItem({ change, pending, open }: { change: ChangeDetail; pending: boolean; open: boolean }) {
  const graph = useExplorer((s) => s.app!.graph);
  // An import can hold hundreds of documents: each diff is worked out when it is opened.
  const [shown, setShown] = useState(open);
  const type = typeOfId(change.id);
  const name = (change.document as { name?: string } | undefined)?.name ?? (change.before as { name?: string } | null)?.name;
  const kind = !change.document ? "deleted" : change.before ? "changed" : "added";
  const conflict = pending && change.currentRevision !== change.baseRevision;
  return (
    <li className="change-item" data-doc={change.id}>
      <details open={shown} onToggle={(e) => setShown(e.currentTarget.open)}>
        <summary>
          <span className={`tag change-${kind}`}>{kind}</span> <span className="muted">{type ? TYPE_META[type].label : ""}</span>{" "}
          {graph.has(change.id) ? <ObjectLink graph={graph} id={change.id} /> : <strong>{name ?? change.id}</strong>}
          {change.path && <span className="mono muted"> {change.path}</span>}
          {conflict && (
            <span className="tag v-error" title={`Made against revision ${change.baseRevision}; the document is now at revision ${change.currentRevision}.`}>
              conflict
            </span>
          )}
        </summary>
        {shown && <JsonDiff before={change.before} after={change.document ?? null} />}
      </details>
    </li>
  );
}
