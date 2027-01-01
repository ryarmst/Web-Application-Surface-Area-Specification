import { useEffect, useState } from "react";
import type { ChangesetInfo } from "../../backends/types";
import { Author, when } from "../../components/changes";
import { EmptyState } from "../../components/objects";
import "../../design/review.css";
import "../../design/changes.css";
import { appHref, navigate } from "../../routing";
import { useExplorer } from "../../store/explorer";
import { ChangesetDetail } from "./ChangesetDetail";

type Filter = "pending" | "all";

/**
 * The changeset review queue of a store-backed application (M5 S2, left over from M7):
 * changesets created as pending (`wasms import --pending`, and later LLM writes) wait here.
 * Each is summarised in the model's terms. Every document, and every Observation in one, can be
 * accepted, rejected or edited alone; the rest goes on waiting (ADR 0030). With "All", every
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
