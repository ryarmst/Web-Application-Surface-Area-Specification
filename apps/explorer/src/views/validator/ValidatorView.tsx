import { ANALYSIS_RULES, type AnalysisFix, type AnalysisResult, type Graph, type LintLevel, type Suppression } from "@wasms/core";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ShowMore, useRowLimit } from "../../components/ShowMore";
import { notify } from "../../actions/notice";
import { LevelBadge } from "../../components/badges";
import { ObjectLink, useSelect } from "../../components/objects";
import { openAddObservation, openRaiseFinding } from "../../dialogs/lazy";
import { setField } from "../../editors/fields";
import { appHref, navigate, useRoute } from "../../routing";
import { explorerStore, useExplorer } from "../../store/explorer";

type Group = LintLevel | "analysis";

const GROUPS: Array<{ group: Group; title: string; text: string }> = [
  { group: "error", title: "Structure", text: "The graph is broken: schema failures, unresolved references, invalid expressions." },
  { group: "mapped", title: "Completeness", text: "The model is valid but incomplete: missing descriptions, unverified assertions, opaque Shapes." },
  { group: "scan-ready", title: "Scan readiness", text: "What a scanner still needs: Observations, signatures, authentication paths." },
  {
    group: "analysis",
    title: "Analysis",
    text: "Heuristics that point at likely problems in the model or the target (docs/analysis-rules.md). They can be wrong: suppress a result with a reason when it is.",
  },
];

/** One row of the table: a lint finding or an analysis result. */
interface Row {
  group: Group;
  rule: string;
  message: string;
  id?: string;
  path?: string;
  suggestion?: string;
  result?: AnalysisResult;
  suppression?: Suppression;
}

/** The object a row is about, for grouping: Observations count under their Interaction. */
const ownerOf = (graph: Graph, id: string | undefined) => (id ? (graph.observation(id)?.interaction.id ?? id) : "");

/** The validator (plan 7): lint levels and analysis results, with filters, suppressions and quick fixes. */
export default function ValidatorView({ graph, sel }: { graph: Graph; sel?: string }) {
  const validation = useExplorer((s) => s.validation);
  const evidenceCheck = useExplorer((s) => s.evidenceCheck);
  const suppressions = useExplorer((s) => s.suppressions);
  const app = useExplorer((s) => s.app);
  const select = useSelect();
  const [group, setGroup] = useState<Group | "all">("all");
  // A link can name a rule (`?rule=WASMS-A004`, from the Glossary); the Validator then opens filtered to it.
  const route = useRoute();
  const routeRule = "query" in route ? route.query.rule : undefined;
  const [rule, setRule] = useState(routeRule ?? "");
  useEffect(() => {
    if (routeRule) setRule(routeRule);
  }, [routeRule]);
  const [text, setText] = useState("");
  const [groupBy, setGroupBy] = useState<"none" | "rule" | "object">("none");
  const [showSuppressed, setShowSuppressed] = useState(false);
  const [suppressing, setSuppressing] = useState<{ keys: string[]; reason: string }>();
  const writable = !!app && !app.backend.readOnly;
  const canSuppress = !!app?.backend.saveSuppressions;

  const rows = useMemo(() => {
    const byKey = new Map(suppressions.map((s) => [s.key, s]));
    // An evidence check's results stay until it runs again; leave out objects deleted since.
    const analysis = [...validation.analysis, ...evidenceCheck.results.filter((r) => graph.has(r.id))];
    const out: Row[] = validation.findings.map((f) => ({ group: f.level, rule: f.rule, message: f.message, id: f.id, path: f.path, suggestion: f.suggestion }));
    for (const r of analysis) out.push({ group: "analysis", rule: r.rule, message: r.message, id: r.id, path: r.path, suggestion: r.suggestion, result: r, suppression: byKey.get(r.key) });
    return out;
  }, [validation, evidenceCheck.results, suppressions, graph]);

  const active = rows.filter((r) => !r.suppression);
  const suppressedCount = rows.length - active.length;
  const count = (g: Group) => active.filter((r) => r.group === g).length;
  const needle = text.trim().toLowerCase();
  const shown = rows.filter(
    (r) =>
      (showSuppressed || !r.suppression) &&
      (group === "all" || r.group === group) &&
      (!rule || r.rule === rule) &&
      (!needle || r.message.toLowerCase().includes(needle) || (r.id ?? "").toLowerCase().includes(needle) || nameOf(graph, r.id).toLowerCase().includes(needle)),
  );
  const rules = [...new Set(rows.filter((r) => group === "all" || r.group === group).map((r) => r.rule))].sort();

  const sections = useMemo(() => {
    if (groupBy === "none") return [{ key: "", title: "", rows: shown }];
    const map = new Map<string, Row[]>();
    for (const r of shown) {
      const key = groupBy === "rule" ? r.rule : ownerOf(graph, r.id);
      (map.get(key) ?? map.set(key, []).get(key)!).push(r);
    }
    return [...map].map(([key, list]) => ({
      key,
      title: groupBy === "rule" ? `${key} · ${ANALYSIS_RULES[key]?.title ?? list[0]!.rule}` : key ? nameOf(graph, key) : "Whole model",
      rows: list,
    }));
  }, [shown, groupBy, graph]);

  // Only the first rows are mounted; a filter change starts again from the first.
  const [limit, setLimit] = useRowLimit(`${group}|${rule}|${needle}|${groupBy}|${showSuppressed}`);
  const visible = useMemo(() => {
    let budget = limit;
    return sections
      .map((section) => {
        const rows = section.rows.slice(0, Math.max(0, budget));
        budget -= rows.length;
        return { ...section, visibleRows: rows };
      })
      .filter((section) => section.visibleRows.length);
  }, [sections, limit]);

  const focus = (id: string) => app && navigate(appHref(app.summary.slug, "graph", [], { sel: id, focus: ownerOf(graph, id) }));
  const suppress = async (keys: string[], reason: string) => {
    const results = rows.filter((r) => r.result && keys.includes(r.result.key)).map((r) => r.result!);
    try {
      if (await explorerStore().getState().suppress(results, reason)) notify(results.length === 1 ? "Suppressed 1 result" : `Suppressed ${results.length} results`);
      setSuppressing(undefined);
    } catch (err) {
      notify(`Could not save suppressions: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const unsuppress = (key: string) => void explorerStore().getState().unsuppress([key]).catch((err: unknown) => notify(`Could not save suppressions: ${err instanceof Error ? err.message : String(err)}`));

  const runFix = (r: AnalysisResult, fix: AnalysisFix) => {
    if (fix.action === "raise-finding") openRaiseFinding(r.id, r, { kind: fix.kind, code: fix.code, targetRefs: fix.targetRefs });
    else if (fix.action === "add-observation") openAddObservation(fix.interactionRef, undefined, fix.disposition);
    else void setField(fix.id, ["reviewStatus"], fix.reviewStatus, fix.label);
  };

  const evidenceNote = (): ReactNode => {
    if (!app?.evidence.length) return null;
    const stale = evidenceCheck.status === "done" && evidenceCheck.graph !== graph;
    const label =
      evidenceCheck.status === "running"
        ? "Checking evidence…"
        : evidenceCheck.status === "done"
          ? `Checked ${evidenceCheck.exchanges} exchanges · ${evidenceCheck.ms} ms${stale ? " · the model has changed since" : ""}`
          : evidenceCheck.status === "failed"
            ? `Evidence check failed: ${evidenceCheck.message}`
            : `${ANALYSIS_RULES["WASMS-A001"]!.title} (A001) and stale evidence (A013) need every exchange loaded.`;
    return (
      <p className="view-note analysis-evidence">
        <span className={evidenceCheck.status === "failed" ? "v-error" : "muted"}>{label}</span>
        <button className="btn small" disabled={evidenceCheck.status === "running"} onClick={() => void explorerStore().getState().checkEvidence()}>
          {evidenceCheck.status === "done" ? "Check again" : "Check evidence"}
        </button>
      </p>
    );
  };

  return (
    <section className="view validator-view" aria-label="Validator">
      <header className="view-header">
        <h1>Validator</h1>
        <span className="muted mono">
          {validation.status === "done" ? `${active.length} results · ${validation.ms} ms` : validation.status === "failed" ? "" : "validating…"}
        </span>
        <div className="segmented" role="radiogroup" aria-label="Group">
          {(["all", ...GROUPS.map((g) => g.group)] as const).map((g) => (
            <button
              key={g}
              role="radio"
              aria-checked={group === g}
              className={group === g ? "on" : ""}
              onClick={() => {
                setGroup(g);
                setRule("");
              }}
            >
              {g === "all" ? "All" : GROUPS.find((x) => x.group === g)!.title}
              <span className="num">{g === "all" ? active.length : count(g)}</span>
            </button>
          ))}
        </div>
      </header>
      <div className="view-toolbar validator-toolbar">
        <input className="filter" type="search" placeholder="Filter by object or message" aria-label="Filter results" value={text} onChange={(e) => setText(e.target.value)} />
        <label>
          Rule{" "}
          <select aria-label="Rule" value={rule} onChange={(e) => setRule(e.target.value)}>
            <option value="">All rules</option>
            {rules.map((r) => (
              <option key={r} value={r}>
                {r}
                {ANALYSIS_RULES[r] ? ` · ${ANALYSIS_RULES[r].title}` : ""}
              </option>
            ))}
          </select>
        </label>
        <span className="toolbar-group">
          Group by
          <span className="segmented small" role="radiogroup" aria-label="Group by">
            {(["none", "rule", "object"] as const).map((g) => (
              <button key={g} role="radio" aria-checked={groupBy === g} className={groupBy === g ? "on" : ""} onClick={() => setGroupBy(g)}>
                {g === "none" ? "Nothing" : g === "rule" ? "Rule" : "Object"}
              </button>
            ))}
          </span>
        </span>
        <label>
          <input type="checkbox" checked={showSuppressed} onChange={(e) => setShowSuppressed(e.target.checked)} /> Show suppressed ({suppressedCount})
        </label>
      </div>
      {validation.status === "failed" && (
        <p className="notice error" role="alert">
          Validation failed: {validation.message}
        </p>
      )}
      {group !== "all" && <p className="view-note">{GROUPS.find((g) => g.group === group)!.text}</p>}
      {(group === "analysis" || group === "all") && evidenceNote()}
      {group === "analysis" && !canSuppress && <p className="view-note muted">This application is read-only, so suppressions cannot be recorded here. Edit a copy to keep them.</p>}
      {validation.status === "done" && shown.length === 0 ? (
        <p className="view-note">No results here.</p>
      ) : (
        <div className="table-scroll">
          <table className="data-table validator-table">
            <thead>
              <tr>
                <th scope="col">{group === "analysis" ? "Confidence" : group === "all" ? "Level / confidence" : "Level"}</th>
                <th scope="col">Rule</th>
                <th scope="col">Object</th>
                <th scope="col">Message</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            {visible.map((section) => {
              const open = section.rows.filter((r) => r.result && !r.suppression).map((r) => r.result!.key);
              return (
                <tbody key={section.key}>
                  {section.title && (
                    <tr className="group-row">
                      <th scope="rowgroup" colSpan={4}>
                        {section.title} <span className="num muted">{section.rows.length}</span>
                      </th>
                      <td className="row-actions">
                        {canSuppress && open.length > 1 && (
                          <div>
                            <button className="btn small" onClick={() => setSuppressing({ keys: open, reason: "" })}>
                              Suppress {open.length}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  )}
                  {suppressing && section.title && suppressing.keys.length > 1 && suppressing.keys.every((k) => open.includes(k)) && (
                    <SuppressForm value={suppressing} onChange={setSuppressing} onSubmit={() => void suppress(suppressing.keys, suppressing.reason)} />
                  )}
                  {section.visibleRows.map((r, i) => (
                    <RowView
                      key={r.result?.key ?? `${r.rule}-${r.id ?? ""}-${r.path ?? ""}-${i}`}
                      graph={graph}
                      row={r}
                      selected={!!r.id && r.id === sel}
                      onSelect={() => r.id && select(r.id)}
                      onFocus={() => r.id && focus(r.id)}
                      writable={writable}
                      canSuppress={canSuppress}
                      onSuppress={() => r.result && setSuppressing({ keys: [r.result.key], reason: "" })}
                      onUnsuppress={() => r.result && unsuppress(r.result.key)}
                      onFix={(fix) => r.result && runFix(r.result, fix)}
                      form={
                        suppressing && suppressing.keys.length === 1 && suppressing.keys[0] === r.result?.key ? (
                          <SuppressForm value={suppressing} onChange={setSuppressing} onSubmit={() => void suppress(suppressing.keys, suppressing.reason)} />
                        ) : undefined
                      }
                    />
                  ))}
                </tbody>
              );
            })}
          </table>
          <ShowMore shown={Math.min(limit, shown.length)} total={shown.length} noun="results" onShow={setLimit} />
        </div>
      )}
    </section>
  );
}

function nameOf(graph: Graph, id: string | undefined): string {
  if (!id) return "";
  return (graph.get(id) as { name?: string } | undefined)?.name ?? graph.observation(id)?.observation.name ?? id;
}

function RowView(props: {
  graph: Graph;
  row: Row;
  selected: boolean;
  writable: boolean;
  canSuppress: boolean;
  form?: ReactNode;
  onSelect(): void;
  onFocus(): void;
  onSuppress(): void;
  onUnsuppress(): void;
  onFix(fix: AnalysisFix): void;
}) {
  const { graph, row: r } = props;
  const stop = (run: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    run();
  };
  return (
    <>
      <tr className={[props.selected ? "selected" : "", r.suppression ? "suppressed" : ""].join(" ").trim() || undefined} onClick={props.onSelect}>
        <td>{r.result ? <span className={`badge confidence-${r.result.confidence}`} data-term={`concept.analysis-confidence#${r.result.confidence}`}>{r.result.confidence}</span> : <LevelBadge level={r.group as LintLevel} />}</td>
        <td className="mono">
          <span data-term={`rule.${r.rule}`}>{r.rule}</span>
        </td>
        <td>
          {r.id ? <ObjectLink graph={graph} id={r.id} /> : "—"}
          {r.path && <small className="mono block muted">{r.path}</small>}
          {r.result?.related?.map((id) => (
            <small key={id} className="block">
              <ObjectLink graph={graph} id={id} />
            </small>
          ))}
        </td>
        <td>
          {r.message}
          {r.suggestion && <small className="block muted">{r.suggestion}</small>}
          {r.suppression && (
            <small className="block muted">
              Suppressed{r.suppression.reason ? `: ${r.suppression.reason}` : ""}
              {r.suppression.createdAt ? ` (${r.suppression.createdAt.slice(0, 10)})` : ""}
            </small>
          )}
        </td>
        <td className="row-actions">
          <div>
            {props.writable && !r.suppression && r.result?.fixes?.map((fix) => (
              <button key={fix.label} className="btn small" onClick={stop(() => props.onFix(fix))}>
                {fix.label}
              </button>
            ))}
            {r.id && (
              <button className="btn small" onClick={stop(props.onFocus)}>
                Focus in graph
              </button>
            )}
            {r.result && props.canSuppress && (
              <button className="btn small" onClick={stop(r.suppression ? props.onUnsuppress : props.onSuppress)}>
                {r.suppression ? "Unsuppress" : "Suppress"}
              </button>
            )}
          </div>
        </td>
      </tr>
      {props.form}
    </>
  );
}

function SuppressForm({ value, onChange, onSubmit }: { value: { keys: string[]; reason: string }; onChange(v?: { keys: string[]; reason: string }): void; onSubmit(): void }) {
  return (
    <tr className="suppress-row">
      <td colSpan={5}>
        <form
          className="inline-form"
          onKeyDown={(e) => e.key === "Escape" && onChange(undefined)}
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit();
          }}
        >
          <input autoFocus aria-label="Reason" placeholder={value.keys.length > 1 ? `Why these ${value.keys.length} results are acceptable` : "Why this result is acceptable"} value={value.reason} onChange={(e) => onChange({ ...value, reason: e.target.value })} />
          <button className="btn small primary" type="submit">
            Suppress
          </button>
          <button className="btn small" type="button" onClick={() => onChange(undefined)}>
            Cancel
          </button>
        </form>
      </td>
    </tr>
  );
}
