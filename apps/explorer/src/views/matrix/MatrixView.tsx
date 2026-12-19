import type { Graph } from "@wasms/core";
import { useMemo } from "react";
import { DispositionMark, Untested } from "../../components/badges";
import { useSelect } from "../../components/objects";
import { authzMatrix, interactionSummary } from "../../model/describe";
import { appHref, navigate } from "../../routing";

const COMPOSABLE = new Set(["rest", "document"]);

/** Interactions × States. Ryan reviews this view separately; E4 adds filters and "Add Observation" (plan 8). */
export default function MatrixView({ graph, slug, sel }: { graph: Graph; slug: string; sel?: string }) {
  const select = useSelect();
  const rows = useMemo(() => authzMatrix(graph), [graph]);
  const states = graph.states;
  const untested = rows.reduce((n, r) => n + [...r.cells.values()].filter((c) => c.kind === "untested").length, 0);
  return (
    <section className="view matrix-view" aria-label="Authorization matrix">
      <header className="view-header">
        <h1>Authorization matrix</h1>
        <span className="muted mono">
          {rows.length} × {states.length} · {untested} untested
        </span>
      </header>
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
            {rows.map(({ interaction, cells }) => (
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
                        <button className="cell" onClick={() => select(interaction.id)} title={`${interaction.name} as ${s.name}: untested`}>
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
      </div>
    </section>
  );
}
