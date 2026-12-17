import { useEffect, useMemo, useState } from "react";
import {
  WASMS_VERSION,
  expressionsIn,
  type ExpressionScope,
  type Graph,
  type HttpParameter,
  type Interaction,
  type ParsedExpression,
  type RestRepresentation,
  type ShapeDocument,
  type State,
} from "@wasms/core";
import { transformHttpRequest, type JsonValue } from "@wasms/rest-transformer";
import { bundledExamples, loadBundledExample, loadGraphFromFiles } from "./loadGraph";
import { authzMatrix, buildDiagram, interactionSummary, type GraphNode, type LoadedModel } from "./model";

type View = "graph" | "matrix" | "request" | "lint" | "tutorial";

const VIEWS: Record<View, string> = {
  graph: "Application graph",
  matrix: "Authorization matrix",
  request: "Request composer",
  lint: "Lint",
  tutorial: "Guided tutorial",
};

const kindLabel: Record<GraphNode["kind"], string> = {
  application: "Application",
  target: "Target Scope",
  control: "Control",
  interface: "Interface",
  interaction: "Interaction",
  state: "State",
};

function parseInputValue(value: string, kind?: string): JsonValue {
  if (kind === "integer" || kind === "number") {
    const parsed = Number(value);
    return value === "" || Number.isNaN(parsed) ? value : parsed;
  }
  if (kind === "boolean") return value === "true";
  return value;
}

function GraphView({ graph, selectedId, onSelect, onCompose }: { graph: Graph; selectedId: string; onSelect: (id: string) => void; onCompose: (id: string) => void }) {
  const diagram = useMemo(() => buildDiagram(graph), [graph]);
  const byId = new Map(diagram.nodes.map((node) => [node.id, node]));
  const selected = byId.get(selectedId) ?? diagram.nodes[0];
  const height = Math.max(540, ...diagram.nodes.map(({ y }) => y + 90));
  const controls = selected?.kind === "interaction" ? graph.activeControls(selected.data as Interaction) : [];
  const findings = selected ? graph.findingsFor(selected.id) : [];

  return (
    <div className="graph-layout">
      <section className="graph-panel" aria-label="Application graph">
        <div className="graph-legend">
          {Object.entries(kindLabel).map(([kind, label]) => (
            <span key={kind} className={`legend-item kind-${kind}`}>
              <i /> {label}
            </span>
          ))}
        </div>
        <svg viewBox={`0 0 1400 ${height}`} role="img" aria-label={`${graph.application?.name} object graph`}>
          <g className="edges">
            {diagram.edges.map((edge) => {
              const from = byId.get(edge.from);
              const to = byId.get(edge.to);
              if (!from || !to) return null;
              return <path key={`${edge.from}-${edge.to}`} d={`M ${from.x + 180} ${from.y + 34} C ${from.x + 225} ${from.y + 34}, ${to.x - 45} ${to.y + 34}, ${to.x} ${to.y + 34}`} />;
            })}
          </g>
          {diagram.nodes.map((node) => (
            <g
              key={node.id}
              className={`graph-node kind-${node.kind} ${node.id === selected?.id ? "selected" : ""}`}
              transform={`translate(${node.x} ${node.y})`}
              onClick={() => onSelect(node.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") onSelect(node.id);
              }}
            >
              <rect width="180" height="68" rx="8" />
              <text className="node-kind" x="12" y="19">{kindLabel[node.kind]}</text>
              <text className="node-label" x="12" y="39">{node.label.slice(0, 24)}</text>
              <text className="node-subtitle" x="12" y="56">{node.subtitle.slice(0, 27)}</text>
            </g>
          ))}
        </svg>
      </section>
      <aside className="detail-panel">
        <p className="eyebrow">{selected ? kindLabel[selected.kind] : "Selection"}</p>
        <h2>{selected?.label}</h2>
        <p>{selected?.subtitle}</p>
        {selected?.kind === "interaction" && ["rest", "document"].includes((selected.data as Interaction).protocol) && (
          <button className="primary" onClick={() => onCompose(selected.id)}>
            Compose request
          </button>
        )}
        {controls.length > 0 && (
          <p className="chips">
            Active Controls: {controls.map((c) => <span key={c.id} className="chip">{c.name}</span>)}
          </p>
        )}
        {findings.length > 0 && (
          <p className="chips">
            Findings: {findings.map((f) => <span key={f.id} className={`chip finding-${f.kind}`}>{f.name}</span>)}
          </p>
        )}
        <details open>
          <summary>Raw object</summary>
          <pre>{JSON.stringify(selected?.data, null, 2)}</pre>
        </details>
      </aside>
    </div>
  );
}

function MatrixView({ graph, onCompose }: { graph: Graph; onCompose: (interactionId: string, observationId?: string) => void }) {
  const rows = useMemo(() => authzMatrix(graph), [graph]);
  const states = graph.states;
  const untested = rows.reduce((n, r) => n + [...r.cells.values()].filter((c) => c.kind === "untested").length, 0);
  return (
    <div className="matrix-view">
      <header>
        <p className="eyebrow">Authorization matrix</p>
        <h2>Interactions × States</h2>
        <p>
          Each cell shows the dispositions observed for that State. <strong>{untested}</strong> applicable combination(s) are untested. Click a cell to compose the request.
        </p>
      </header>
      <div className="table-scroll">
        <table className="matrix">
          <thead>
            <tr>
              <th>Interaction</th>
              {states.map((s) => (
                <th key={s.id}>{s.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ interaction, cells }) => (
              <tr key={interaction.id}>
                <th>
                  {interaction.name}
                  <small>{interactionSummary(interaction)}</small>
                </th>
                {states.map((s) => {
                  const cell = cells.get(s.id)!;
                  if (cell.kind === "not-applicable") return <td key={s.id} className="na">–</td>;
                  if (cell.kind === "untested")
                    return (
                      <td key={s.id} className="untested">
                        untested
                      </td>
                    );
                  // The composer builds HTTP requests for rest and document Interactions only.
                  const composable = interaction.protocol === "rest" || interaction.protocol === "document";
                  return (
                    <td
                      key={s.id}
                      className={composable ? "observed" : "observed static"}
                      title={composable ? "Open in the request composer" : `The composer does not build ${interaction.protocol} requests yet`}
                      onClick={composable ? () => onCompose(interaction.id, cell.observationIds[0]) : undefined}
                    >
                      {cell.dispositions.map((d, i) => (
                        <span key={i} className={`disposition d-${d}`}>{d}</span>
                      ))}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function LintView({ model }: { model: LoadedModel }) {
  const { graph, lint } = model;
  const count = (level: string) => lint.filter((f) => f.level === level).length;
  return (
    <div className="lint-view">
      <header>
        <p className="eyebrow">Lint</p>
        <h2>
          {count("error")} errors · {count("mapped")} mapped · {count("scan-ready")} scan-ready
        </h2>
        <p>Errors mean the graph is broken; mapped and scan-ready findings show what is still incomplete (docs/lint-rules.md).</p>
      </header>
      {lint.length === 0 ? (
        <p className="policy-note">No findings at any level.</p>
      ) : (
        <div className="table-scroll">
          <table className="matrix lint">
            <thead>
              <tr>
                <th>Level</th>
                <th>Rule</th>
                <th>Object</th>
                <th>Message</th>
              </tr>
            </thead>
            <tbody>
              {lint.map((f, i) => (
                <tr key={i}>
                  <td className={`level-${f.level}`}>{f.level}</td>
                  <td>{f.rule}</td>
                  <td>
                    {f.id ? ((graph.get(f.id) as { name?: string } | undefined)?.name ?? f.id) : "—"}
                    {f.path && <small>{f.path}</small>}
                  </td>
                  <td>
                    {f.message}
                    {f.suggestion && <small>{f.suggestion}</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const scopeKey = (e: ParsedExpression) => (e.root === "secrets" ? `$secrets.${e.path[0]}` : `$${[e.root, ...e.path].join(".")}`);

function setScopeValue(scope: ExpressionScope, e: ParsedExpression, value: string) {
  const root = scope as Record<string, unknown>;
  // A bare root such as $statusCode is the value itself.
  if (!e.path.length) {
    root[e.root] = value;
    return;
  }
  let cursor = (root[e.root] ??= {}) as Record<string, unknown>;
  e.path.slice(0, -1).forEach((seg) => (cursor = (cursor[seg] ??= {}) as Record<string, unknown>));
  cursor[e.path.at(-1)!] = value;
}

function RequestComposer({ graph, initial }: { graph: Graph; initial?: { interactionId: string; observationId?: string } }) {
  const interactions = graph.interactions.filter(({ protocol }) => protocol === "rest" || protocol === "document");
  const [interactionId, setInteractionId] = useState(initial?.interactionId ?? interactions[0]?.id ?? "");
  const interaction = interactions.find((i) => i.id === interactionId) ?? interactions[0];
  const observations = interaction?.observations ?? [];
  const [observationId, setObservationId] = useState(initial?.observationId ?? observations[0]?.id ?? "");
  const observation = observations.find(({ id }) => id === observationId);
  const [stateId, setStateId] = useState(observation?.stateRef ?? graph.states[0]?.id ?? "");
  const [values, setValues] = useState<Record<string, JsonValue>>({});
  const [scopeValues, setScopeValues] = useState<Record<string, string>>({});
  const [editedRaw, setEditedRaw] = useState("");

  useEffect(() => {
    if (initial) {
      setInteractionId(initial.interactionId);
      setObservationId(initial.observationId ?? "");
    }
  }, [initial]);

  useEffect(() => {
    const first = interactions.find((i) => i.id === interactionId)?.observations?.[0];
    if (!observations.some((o) => o.id === observationId)) setObservationId(first?.id ?? "");
    setValues({});
  }, [interactionId]);

  useEffect(() => {
    if (observation) setStateId(observation.stateRef);
  }, [observationId]);

  const iface = interaction ? graph.interfaceOf(interaction) : undefined;
  const target = iface ? graph.targetScopeOf(iface) : undefined;
  const state = graph.get(stateId) as State | undefined;

  // Every expression the request needs, so the tester can supply test values.
  const expressions = useMemo(() => {
    const out = new Map<string, ParsedExpression>();
    const sources = [...(state?.request?.inputs ?? []), ...(observation?.inputs ?? []), ...(observation?.variables ?? [])];
    for (const s of sources) {
      if (!s.expression) continue;
      try {
        for (const e of expressionsIn(s.expression)) out.set(scopeKey(e), e);
      } catch {
        /* reported by lint */
      }
    }
    return [...out.entries()];
  }, [state, observation]);

  const scope = useMemo(() => {
    const s: ExpressionScope = {};
    for (const [key, e] of expressions) if (scopeValues[key]) setScopeValue(s, e, scopeValues[key]!);
    return s;
  }, [expressions, scopeValues]);

  const result = useMemo(() => {
    if (!interaction || !target) return undefined;
    return transformHttpRequest({ targetScope: target, interaction, observation, state, principals: graph.principals, values, scope });
  }, [interaction, observation, state, target, values, scope, graph]);

  useEffect(() => setEditedRaw(result?.request.raw ?? ""), [result?.request.raw]);

  if (!interaction || !target) return <p className="empty">This graph has no REST or document Interactions to compose.</p>;
  const parameters = ((interaction.representation as RestRepresentation).parameters ?? []) as HttpParameter[];
  const kindOf = (p: HttpParameter) => p.shape?.kind ?? (p.shapeRef ? (graph.get(p.shapeRef) as ShapeDocument | undefined)?.kind : undefined);

  return (
    <div className="composer-layout">
      <section className="controls-panel">
        <p className="eyebrow">Request context</p>
        <label>
          Interaction
          <select value={interaction.id} onChange={(event) => setInteractionId(event.target.value)}>
            {interactions.map((item) => (
              <option key={item.id} value={item.id}>
                {interactionSummary(item)} — {item.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Observation
          <select value={observation?.id ?? ""} onChange={(event) => setObservationId(event.target.value)}>
            <option value="">(none: parameters only)</option>
            {observations.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name ?? item.id} {item.disposition ? `· ${item.disposition}` : ""}
              </option>
            ))}
          </select>
        </label>
        <label>
          State
          <select value={stateId} onChange={(event) => setStateId(event.target.value)}>
            {graph.states.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>

        {expressions.length > 0 && (
          <>
            <div className="section-heading">
              <h3>Runtime values</h3>
              <span>Not stored</span>
            </div>
            {expressions.map(([key]) => (
              <label key={key}>
                <code>{key}</code>
                <input
                  type={key.startsWith("$secrets") || key.startsWith("$session") ? "password" : "text"}
                  value={scopeValues[key] ?? ""}
                  placeholder="Leave unresolved or provide a test value"
                  onChange={(event) => setScopeValues((current) => ({ ...current, [key]: event.target.value }))}
                />
              </label>
            ))}
          </>
        )}

        <div className="section-heading">
          <h3>Parameter overrides</h3>
          <span>Optional</span>
        </div>
        {parameters.map((parameter) => (
          <label key={parameter.name}>
            {parameter.name} <span className="location">{parameter.in}</span>
            <input
              value={String(values[parameter.name] ?? "")}
              placeholder={parameter.presence === "required" ? "Required unless the Observation supplies it" : "Optional override"}
              onChange={(event) =>
                setValues((current) => {
                  const next = { ...current };
                  if (event.target.value === "") delete next[parameter.name];
                  else next[parameter.name] = parseInputValue(event.target.value, kindOf(parameter));
                  return next;
                })
              }
            />
          </label>
        ))}
        <div className="policy-note">
          <strong>Safe by design.</strong> This tool builds requests only. It does not send traffic or resolve secrets; values typed here stay in this page.
        </div>
      </section>

      <section className="request-panel">
        <div className="request-heading">
          <div>
            <p className="eyebrow">Derived request</p>
            <h2>{interaction.name}</h2>
          </div>
          <button className="secondary" onClick={() => navigator.clipboard.writeText(editedRaw)}>
            Copy raw HTTP
          </button>
        </div>
        <div className="request-url">
          <span>{result?.request.method}</span>
          <code>{result?.request.url}</code>
        </div>
        {(result?.unresolved.length ?? 0) > 0 && (
          <div className="diagnostics warning">
            <strong>{result?.unresolved.length} unresolved value(s)</strong>
            {result?.unresolved.map((item, index) => (
              <p key={`${item.code}-${item.target}-${index}`}>{item.message}</p>
            ))}
          </div>
        )}
        {(result?.diagnostics.length ?? 0) > 0 && (
          <div className="diagnostics">
            {result?.diagnostics.map((item, index) => (
              <p key={`${item.code}-${index}`}>{item.message}</p>
            ))}
          </div>
        )}
        <label className="raw-editor">
          Raw HTTP
          <small>Editable after derivation; changes here do not modify the model.</small>
          <textarea value={editedRaw} onChange={(event) => setEditedRaw(event.target.value)} spellCheck={false} />
        </label>
        <details>
          <summary>Observation</summary>
          <pre>{JSON.stringify(observation ?? null, null, 2)}</pre>
        </details>
      </section>
    </div>
  );
}

const tutorialSteps = [
  { number: "01", title: "Start at the Application", body: "The Application is the root. Everything else points at it with applicationRef; nothing points down, so collections are derived by indexing.", object: "app_01…" },
  { number: "02", title: "Separate reachability from behaviour", body: "A Target Scope says where traffic may go (and what is excluded). An Interface is one surface on it with one protocol: rest, graphql, soap, websocket or document.", object: "Target Scope ← Interface" },
  { number: "03", title: "Model capabilities as Interactions", body: "An Interaction is one capability, identified by a per-protocol signature such as method + path template. Safety levels tell scanners what must not be replayed.", object: "GET /orders/{orderId}" },
  { number: "04", title: "Record behaviour with Observations", body: "An Observation pairs a State with Inputs and records the response, its signature, field-level access and a disposition. Inputs say where their values come from: literal, expression, roleRelative and so on.", object: "State + Inputs → disposition" },
  { number: "05", title: "Sessions come from Workflows", body: "A State names the Workflow that establishes it. The Workflow's outputs feed the State's request inputs as $session values, so the model never stores tokens or passwords.", object: "Bearer {$session.accessToken}" },
  { number: "06", title: "Read the matrix", body: "The authorization matrix shows every Interaction against every State. Untested cells are where to look next; lint shows what else is missing.", object: "Interactions × States" },
];

function Tutorial() {
  return (
    <div className="tutorial">
      <header>
        <p className="eyebrow">Guided tutorial</p>
        <h2>From surface map to request</h2>
        <p>Follow the object chain in the Acme Store example.</p>
      </header>
      <div className="tutorial-grid">
        {tutorialSteps.map((step) => (
          <article key={step.number}>
            <span>{step.number}</span>
            <h3>{step.title}</h3>
            <p>{step.body}</p>
            <code>{step.object}</code>
          </article>
        ))}
      </div>
      <section className="limits">
        <h3>Current limits</h3>
        <ul>
          <li>Requests are built for rest and document Interactions only; GraphQL and SOAP Interactions are browsable but not composed yet.</li>
          <li>The explorer reads models; editing is milestone M7.</li>
          <li>The browser never sends requests, resolves secrets or runs Workflows.</li>
        </ul>
      </section>
    </div>
  );
}

export default function App() {
  const [model, setModel] = useState<LoadedModel>(() => loadBundledExample());
  const [view, setView] = useState<View>("graph");
  const [selectedId, setSelectedId] = useState(model.graph.application!.id);
  const [compose, setCompose] = useState<{ interactionId: string; observationId?: string }>();
  const [loadError, setLoadError] = useState("");
  const { graph } = model;

  const use = (next: LoadedModel) => {
    setModel(next);
    setSelectedId(next.graph.application!.id);
    setCompose(undefined);
    setLoadError("");
  };

  const openComposer = (interactionId: string, observationId?: string) => {
    setCompose({ interactionId, observationId });
    setView("request");
  };

  const errors = model.lint.filter((f) => f.level === "error").length;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">W</span>
          <div>
            <strong>WASMS Explorer</strong>
            <small>Specification {WASMS_VERSION}</small>
          </div>
        </div>
        <nav aria-label="Primary">
          {(Object.keys(VIEWS) as View[]).map((item) => (
            <button key={item} className={view === item ? "active" : ""} onClick={() => setView(item)}>
              {VIEWS[item]}
              {item === "lint" && errors > 0 && <span className="badge">{errors}</span>}
            </button>
          ))}
        </nav>
        <select
          className="example-picker"
          aria-label="Bundled example"
          value={bundledExamples[model.label] ? model.label : ""}
          onChange={(event) => event.target.value && use(loadBundledExample(event.target.value))}
        >
          {!bundledExamples[model.label] && <option value="">{model.label}</option>}
          {Object.keys(bundledExamples).sort().map((name) => (
            <option key={name} value={name}>
              Example: {name}
            </option>
          ))}
        </select>
        <label className="load-button">
          Load graph JSON files
          <input
            type="file"
            accept="application/json,.json"
            multiple
            onChange={(event) => {
              const files = event.target.files;
              if (files?.length)
                loadGraphFromFiles(files).then(use, (error: unknown) => setLoadError(error instanceof Error ? error.message : "Unable to load this graph."));
            }}
          />
        </label>
      </header>
      <div className="model-strip">
        <span>Loaded model</span>
        <strong>{graph.application?.name}</strong>
        <code>{graph.application?.id}</code>
        <span>
          {graph.interactions.length} Interactions · {graph.states.length} States · {graph.findings.length} Findings
        </span>
        {loadError && <em>{loadError}</em>}
      </div>
      <main>
        {view === "graph" && <GraphView graph={graph} selectedId={selectedId} onSelect={setSelectedId} onCompose={(id) => openComposer(id)} />}
        {view === "matrix" && <MatrixView graph={graph} onCompose={openComposer} />}
        {view === "request" && <RequestComposer key={model.label} graph={graph} initial={compose} />}
        {view === "lint" && <LintView model={model} />}
        {view === "tutorial" && <Tutorial />}
      </main>
    </div>
  );
}
