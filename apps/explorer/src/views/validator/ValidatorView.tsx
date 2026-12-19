import type { Graph, LintLevel } from "@wasms/core";
import { useState } from "react";
import { LevelBadge } from "../../components/badges";
import { ObjectLink, useSelect } from "../../components/objects";
import { useExplorer } from "../../store/explorer";

const GROUPS: Array<{ level: LintLevel; title: string; text: string }> = [
  { level: "error", title: "Structure", text: "The graph is broken: schema failures, unresolved references, invalid expressions." },
  { level: "mapped", title: "Completeness", text: "The model is valid but incomplete: missing descriptions, unverified assertions, opaque Shapes." },
  { level: "scan-ready", title: "Scan readiness", text: "What a scanner still needs: Observations, signatures, authentication paths." },
];

/** The validator (renamed from Lint). E4 adds the analysis rules, suppressions and quick fixes (plan 7). */
export default function ValidatorView({ graph, sel }: { graph: Graph; sel?: string }) {
  const validation = useExplorer((s) => s.validation);
  const select = useSelect();
  const [level, setLevel] = useState<LintLevel | "all">("all");
  const shown = validation.findings.filter((f) => level === "all" || f.level === level);
  return (
    <section className="view validator-view" aria-label="Validator">
      <header className="view-header">
        <h1>Validator</h1>
        <span className="muted mono">
          {validation.status === "done" ? `${validation.findings.length} results · ${validation.ms} ms` : validation.status === "failed" ? "" : "validating…"}
        </span>
        <div className="segmented" role="radiogroup" aria-label="Level">
          {(["all", "error", "mapped", "scan-ready"] as const).map((l) => (
            <button key={l} role="radio" aria-checked={level === l} className={level === l ? "on" : ""} onClick={() => setLevel(l)}>
              {l === "all" ? "All" : GROUPS.find((g) => g.level === l)!.title}
              <span className="num">{l === "all" ? validation.findings.length : validation.counts[l]}</span>
            </button>
          ))}
        </div>
      </header>
      {validation.status === "failed" && (
        <p className="notice error" role="alert">
          Validation failed: {validation.message}
        </p>
      )}
      {level !== "all" && <p className="view-note">{GROUPS.find((g) => g.level === level)!.text}</p>}
      {validation.status === "done" && shown.length === 0 ? (
        <p className="view-note">No results at this level.</p>
      ) : (
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Level</th>
                <th scope="col">Rule</th>
                <th scope="col">Object</th>
                <th scope="col">Message</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((f, i) => (
                <tr key={i} className={f.id && f.id === sel ? "selected" : ""} onClick={() => f.id && select(f.id)}>
                  <td>
                    <LevelBadge level={f.level} />
                  </td>
                  <td className="mono">{f.rule}</td>
                  <td>
                    {f.id ? <ObjectLink graph={graph} id={f.id} /> : "—"}
                    {f.path && <small className="mono block muted">{f.path}</small>}
                  </td>
                  <td>
                    {f.message}
                    {f.suggestion && <small className="block muted">{f.suggestion}</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
