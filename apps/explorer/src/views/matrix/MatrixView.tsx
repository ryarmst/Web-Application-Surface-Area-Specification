import type { Graph } from "@wasms/core";
import { useMemo, useState } from "react";
import { ShowMore, useRowLimit } from "../../components/ShowMore";
import { DispositionMark, Untested } from "../../components/badges";
import { useSelect } from "../../components/objects";
import { openAddObservation } from "../../dialogs/lazy";
import { useExplorer } from "../../store/explorer";
import { COMPOSABLE } from "../composer/compose";
import { authzMatrix, interactionSummary } from "../../model/describe";
import { appHref, navigate } from "../../routing";


const REVIEW = ["unreviewed", "in-progress", "reviewed", "out-of-scope"];

/** Interactions × States, with filters and "Add Observation" on untested cells (plan 8). */
export default function MatrixView({ graph, slug, sel }: { graph: Graph; slug: string; sel?: string }) {
  const select = useSelect();
  const writable = useExplorer((s) => !!s.app && !s.app.backend.readOnly);
  const all = useMemo(() => authzMatrix(graph), [graph]);
  const [iface, setIface] = useState("");
  const [group, setGroup] = useState("");
  const [review, setReview] = useState("");
  const [gaps, setGaps] = useState(false);
  const groups = useMemo(() => [...new Set(graph.interactions.map((i) => i.group).filter((g): g is string => !!g))].sort(), [graph]);
  const rows = all.filter(
    ({ interaction, cells }) =>
      (!iface || interaction.interfaceRef === iface) &&
      (!group || interaction.group === group) &&
      (!review || (interaction.reviewStatus ?? "unreviewed") === review) &&
      (!gaps || [...cells.values()].some((c) => c.kind === "untested")),
  );
  // With one Interface chosen, States that cannot use it are left out.
  const states = graph.states.filter((s) => !iface || rows.some((r) => r.cells.get(s.id)?.kind !== "not-applicable"));
  const [limit, setLimit] = useRowLimit(`${iface}|${group}|${review}|${gaps}`);
  const untested = rows.reduce((n, r) => n + [...r.cells.values()].filter((c) => c.kind === "untested").length, 0);
  const choose = (label: string, value: string, set: (v: string) => void, options: Array<{ value: string; label: string }>) => (
    <label>
      {label}{" "}
      <select aria-label={label} value={value} onChange={(e) => set(e.target.value)}>
        <option value="">All</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <section className="view matrix-view" aria-label="Authorization matrix">
      <header className="view-header">
        <h1>Authorization matrix</h1>
        <span className="muted mono">
          {rows.length} × {states.length} · {untested} untested
        </span>
      </header>
      <div className="view-toolbar">
        {graph.interfaces.length > 1 && choose("Interface", iface, setIface, graph.interfaces.map((i) => ({ value: i.id, label: i.name })))}
        {groups.length > 0 && choose("Group", group, setGroup, groups.map((g) => ({ value: g, label: g })))}
        {choose("Review status", review, setReview, REVIEW.map((r) => ({ value: r, label: r })))}
        <label>
          <input type="checkbox" checked={gaps} onChange={(e) => setGaps(e.target.checked)} /> Gaps only
        </label>
      </div>
      {rows.length === 0 && all.length > 0 ? (
        <p className="view-note">
          No Interactions match these filters.{" "}
          <button
            className="btn small"
            onClick={() => {
              setIface("");
              setGroup("");
              setReview("");
              setGaps(false);
            }}
          >
            Clear filters
          </button>
        </p>
      ) : (
        <div className="table-scroll">
          <table className="data-table matrix">
            <thead>
              <tr>
                <th scope="col">Interaction</th>
                {states.map((s) => (
                  <th key={s.id} scope="col" className={s.id === sel ? "selected" : ""}>
                    <button className="link" onClick={() => select(s.id)}>
                      {s.name}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map(({ interaction, cells }) => (
                <tr key={interaction.id} className={interaction.id === sel ? "selected" : ""}>
                  <th scope="row">
                    <button className="link" onClick={() => select(interaction.id)}>
                      {interaction.name}
                    </button>
                    <small className="mono">{interactionSummary(interaction)}</small>
                  </th>
                  {states.map((s) => {
                    const cell = cells.get(s.id)!;
                    if (cell.kind === "not-applicable")
                      return (
                        <td key={s.id} className="na" title="Not applicable">
                          –
                        </td>
                      );
                    if (cell.kind === "untested")
                      return (
                        <td key={s.id} className="untested">
                          <button
                            className="cell"
                            onClick={() => (writable ? openAddObservation(interaction.id, s.id) : select(interaction.id))}
                            title={`${interaction.name} as ${s.name}: untested${writable ? ". Add an Observation" : ""}`}
                            aria-label={writable ? `Add Observation: ${interaction.name} as ${s.name}` : undefined}
                          >
                            <Untested />
                          </button>
                        </td>
                      );
                    const composable = COMPOSABLE.has(interaction.protocol);
                    const first = cell.observationIds[0]!;
                    return (
                      <td key={s.id} className={cell.observationIds.includes(sel ?? "") ? "observed selected" : "observed"}>
                        <button
                          className="cell"
                          title={composable ? "Open in the request composer" : "Select the Observation"}
                          onClick={() => (composable ? navigate(appHref(slug, "composer", [interaction.id, first], { sel: first })) : select(first))}
                        >
                          {cell.dispositions.map((d, i) => (
                            <DispositionMark key={i} value={d} />
                          ))}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <ShowMore shown={Math.min(limit, rows.length)} total={rows.length} noun="Interactions" onShow={setLimit} />
        </div>
      )}
    </section>
  );
}
