import { useEffect, useMemo, useState } from "react";
import {
  transformRestRequest,
  type JsonValue,
  type Observation,
} from "@wasms/rest-transformer";
import exampleModel from "../../../examples/simple-spa/application.json";
import {
  buildGraph,
  findInteraction,
  findInterfaceForInteraction,
  findState,
  findTarget,
  type GraphNode,
  type WasmsApplication,
} from "./model";

type View = "graph" | "request" | "tutorial";

const kindLabel: Record<GraphNode["kind"], string> = {
  application: "Application",
  target: "Target Scope",
  interface: "Interface",
  interaction: "Interaction",
  state: "State",
};

function parseInputValue(value: string, dataType?: string): JsonValue {
  if (dataType === "integer") {
    const parsed = Number.parseInt(value, 10);
    return Number.isNaN(parsed) ? value : parsed;
  }
  if (dataType === "number") {
    const parsed = Number(value);
    return Number.isNaN(parsed) ? value : parsed;
  }
  if (dataType === "boolean") return value === "true";
  return value;
}

function GraphView({
  application,
  selectedId,
  onSelect,
}: {
  application: WasmsApplication;
  selectedId: string;
  onSelect: (node: GraphNode) => void;
}) {
  const graph = useMemo(() => buildGraph(application), [application]);
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const selected = byId.get(selectedId) ?? graph.nodes[0];
  const height = Math.max(540, ...graph.nodes.map(({ y }) => y + 90));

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
        <svg viewBox={`0 0 1180 ${height}`} role="img" aria-label={`${application.name} object graph`}>
          <g className="edges">
            {graph.edges.map((edge) => {
              const from = byId.get(edge.from);
              const to = byId.get(edge.to);
              if (!from || !to) return null;
              return (
                <path
                  key={`${edge.from}-${edge.to}`}
                  d={`M ${from.x + 180} ${from.y + 34} C ${from.x + 225} ${from.y + 34}, ${to.x - 45} ${to.y + 34}, ${to.x} ${to.y + 34}`}
                />
              );
            })}
          </g>
          {graph.nodes.map((node) => (
            <g
              key={node.id}
              className={`graph-node kind-${node.kind} ${node.id === selected?.id ? "selected" : ""}`}
              transform={`translate(${node.x} ${node.y})`}
              onClick={() => onSelect(node)}
              role="button"
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") onSelect(node);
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
        {selected?.kind === "interaction" &&
          (selected.data as { representation?: { formType?: string } }).representation?.formType === "rest" && (
          <button className="primary" onClick={() => window.dispatchEvent(new CustomEvent("compose", { detail: selected.id }))}>
            Compose request
          </button>
        )}
        <details open>
          <summary>Raw object</summary>
          <pre>{JSON.stringify(selected?.data, null, 2)}</pre>
        </details>
      </aside>
    </div>
  );
}

function RequestComposer({
  application,
  initialInteractionId,
}: {
  application: WasmsApplication;
  initialInteractionId?: string;
}) {
  const interactions = application.interfaces
    .flatMap(({ interactions = [] }) => interactions)
    .filter(({ representation }) => representation.formType === "rest");
  const [interactionId, setInteractionId] = useState(initialInteractionId ?? interactions[0]?.id ?? "");
  const interaction = findInteraction(application, interactionId) ?? interactions[0];
  const observations = interaction?.observations ?? [];
  const [observationId, setObservationId] = useState(observations[0]?.id ?? "");
  const observation = observations.find(({ id }) => id === observationId) ?? observations[0];
  const [stateId, setStateId] = useState(observation?.stateRef ?? application.states?.[0]?.id ?? "");
  const [values, setValues] = useState<Record<string, JsonValue>>({});
  const [runtimeValues, setRuntimeValues] = useState<Record<string, JsonValue>>({});
  const [editedRaw, setEditedRaw] = useState("");

  useEffect(() => {
    if (initialInteractionId && findInteraction(application, initialInteractionId)) {
      setInteractionId(initialInteractionId);
    }
  }, [application, initialInteractionId]);

  useEffect(() => {
    const next = findInteraction(application, interactionId)?.observations?.[0];
    setObservationId(next?.id ?? "");
    setStateId(next?.stateRef ?? application.states?.[0]?.id ?? "");
    setValues({});
    setRuntimeValues({});
  }, [application, interactionId]);

  useEffect(() => {
    if (observation) setStateId(observation.stateRef);
  }, [observationId]);

  const iface = interaction ? findInterfaceForInteraction(application, interaction.id) : undefined;
  const target = iface ? findTarget(application, iface.targetScopeRef) : undefined;
  const state = findState(application, stateId);
  const variableDefinitions = (observation as Observation & {
    variables?: Array<{ name: string; description?: string; example?: JsonValue; dataType?: string }>;
  } | undefined)?.variables ?? [];
  const runtimeExpressions = state?.request?.inputs
    ?.map(({ from }) => from)
    .filter((value): value is string => Boolean(value)) ?? [];

  const result = useMemo(() => {
    if (!interaction || !target) return undefined;
    return transformRestRequest({
      targetScope: target,
      interaction,
      observation,
      state,
      values,
      runtimeValues,
    });
  }, [interaction, observation, state, target, values, runtimeValues]);

  useEffect(() => {
    setEditedRaw(result?.request.raw ?? "");
  }, [result?.request.raw]);

  if (!interaction || !target) return <p>No executable REST Interaction is available.</p>;

  return (
    <div className="composer-layout">
      <section className="controls-panel">
        <p className="eyebrow">Request context</p>
        <label>
          Interaction
          <select value={interaction.id} onChange={(event) => setInteractionId(event.target.value)}>
            {interactions.map((item) => (
              <option key={item.id} value={item.id}>
                {item.representation.method} {item.representation.path} — {item.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Observation
          <select value={observation?.id ?? ""} onChange={(event) => setObservationId(event.target.value)}>
            {observations.map((item) => (
              <option key={item.id} value={item.id}>{item.description ?? item.id}</option>
            ))}
          </select>
        </label>
        <label>
          State
          <select value={stateId} onChange={(event) => setStateId(event.target.value)}>
            {application.states?.map((item) => (
              <option key={item.id} value={item.id}>{item.name ?? item.id}</option>
            ))}
          </select>
        </label>

        <div className="section-heading">
          <h3>Values</h3>
          <span>Tester supplied</span>
        </div>
        {variableDefinitions.map((variable) => (
          <label key={variable.name}>
            {variable.name}
            <small>{variable.description}</small>
            <input
              value={String(values[variable.name] ?? variable.example ?? "")}
              placeholder={variable.example === undefined ? "Unresolved" : String(variable.example)}
              onChange={(event) =>
                setValues((current) => ({
                  ...current,
                  [variable.name]: parseInputValue(event.target.value, variable.dataType),
                }))
              }
            />
          </label>
        ))}
        {interaction.representation.parameters
          ?.filter((parameter) => !variableDefinitions.some(({ name }) => name === parameter.name))
          .map((parameter) => (
            <label key={parameter.name}>
              {parameter.name} <span className="location">{parameter.in}</span>
              <small>{parameter.description}</small>
              <input
                value={String(values[parameter.name] ?? "")}
                placeholder={parameter.required ? "Required if not supplied by observation" : "Optional override"}
                onChange={(event) =>
                  setValues((current) => ({
                    ...current,
                    [parameter.name]: parseInputValue(event.target.value, parameter.dataType),
                  }))
                }
              />
            </label>
          ))}
        {runtimeExpressions.map((expression) => (
          <label key={expression}>
            Runtime value
            <small>{expression}</small>
            <input
              type="password"
              value={String(runtimeValues[expression] ?? "")}
              placeholder="Leave unresolved or provide a test value"
              onChange={(event) =>
                setRuntimeValues((current) => ({ ...current, [expression]: event.target.value }))
              }
            />
          </label>
        ))}
        <div className="policy-note">
          <strong>Safe by design.</strong> This browser tool generates requests only. It does not send traffic or resolve secret references.
        </div>
      </section>

      <section className="request-panel">
        <div className="request-heading">
          <div>
            <p className="eyebrow">Derived request</p>
            <h2>{interaction.name}</h2>
          </div>
          <button
            className="secondary"
            onClick={() => navigator.clipboard.writeText(editedRaw)}
          >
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
          <summary>Transformation inputs</summary>
          <pre>{JSON.stringify({ target, state, observation, representation: interaction.representation }, null, 2)}</pre>
        </details>
      </section>
    </div>
  );
}

const tutorialSteps = [
  {
    number: "01",
    title: "Start at the Application",
    body: "The Application is the graph root. It names the system and links its reachable targets, interfaces, shared States, roles, principals, data model, and workflows.",
    object: "acme:store",
  },
  {
    number: "02",
    title: "Separate reachability from behavior",
    body: "Target Scope describes where traffic can go. Interface describes one surface and its Form. The example REST Interface binds to a concrete HTTPS base URL.",
    object: "TargetScope → Interface → REST Form",
  },
  {
    number: "03",
    title: "Model capabilities as Interactions",
    body: "An Interaction says what capability was observed. Its REST representation supplies method, path template, parameter locations, and content types.",
    object: "GET /users/{userId}",
  },
  {
    number: "04",
    title: "Record behavior with Observations",
    body: "Observations bind one State and specific inputs to outputs, outcomes, and a disposition. The profile Interaction has self-access and other-owner variants.",
    object: "state + inputs → disposition",
  },
  {
    number: "05",
    title: "Use State for ambient request values",
    body: "A State identifies the acting role/principal and request-shaping Inputs such as Authorization. The explorer never resolves the Principal secret automatically.",
    object: "$principal.credential.secretRef",
  },
  {
    number: "06",
    title: "Derive, inspect, then automate",
    body: "The transformer combines Target Scope, representation, selected Observation, State, and supplied values. Missing values remain explicit diagnostics rather than invented data.",
    object: "WASMS objects → raw HTTP",
  },
];

function Tutorial() {
  return (
    <div className="tutorial">
      <header>
        <p className="eyebrow">Guided tutorial</p>
        <h2>From surface map to viable request</h2>
        <p>Follow the object chain used by the Acme Store example.</p>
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
        <h3>Proof-of-concept boundaries</h3>
        <ul>
          <li>REST request construction only; GraphQL and WebSocket Forms remain schema stubs.</li>
          <li>The caller selects an Observation. The specification does not yet define automatic sibling selection.</li>
          <li>Runtime expressions are exact-value lookups, not a general expression evaluator.</li>
          <li>The browser does not send requests, resolve secrets, or execute Workflows.</li>
        </ul>
      </section>
    </div>
  );
}

export default function App() {
  const [application, setApplication] = useState<WasmsApplication>(exampleModel as unknown as WasmsApplication);
  const [view, setView] = useState<View>("graph");
  const [selectedId, setSelectedId] = useState(application.id);
  const [composeInteractionId, setComposeInteractionId] = useState<string>();
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    const compose = (event: Event) => {
      const interactionId = (event as CustomEvent<string>).detail;
      if (interactionId) {
        setComposeInteractionId(interactionId);
        setView("request");
      }
    };
    window.addEventListener("compose", compose);
    return () => window.removeEventListener("compose", compose);
  }, []);

  const loadModel = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text()) as WasmsApplication;
      if (!parsed.id || !Array.isArray(parsed.interfaces) || !Array.isArray(parsed.targetScopes)) {
        throw new Error("Expected an inline Application document with interfaces and targetScopes.");
      }
      setApplication(parsed);
      setSelectedId(parsed.id);
      setLoadError("");
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Unable to load this model.");
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">W</span>
          <div>
            <strong>WASMS Explorer</strong>
            <small>Specification 0.3.0 · REST proof of concept</small>
          </div>
        </div>
        <nav aria-label="Primary">
          {(["graph", "request", "tutorial"] as View[]).map((item) => (
            <button key={item} className={view === item ? "active" : ""} onClick={() => setView(item)}>
              {item === "graph" ? "Application graph" : item === "request" ? "Request composer" : "Guided tutorial"}
            </button>
          ))}
        </nav>
        <label className="load-button">
          Load Application JSON
          <input
            type="file"
            accept="application/json,.json"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void loadModel(file);
            }}
          />
        </label>
      </header>
      <div className="model-strip">
        <span>Loaded model</span>
        <strong>{application.name}</strong>
        <code>{application.id}</code>
        {loadError && <em>{loadError}</em>}
      </div>
      <main>
        {view === "graph" && (
          <GraphView
            application={application}
            selectedId={selectedId}
            onSelect={(node) => setSelectedId(node.id)}
          />
        )}
        {view === "request" && (
          <RequestComposer application={application} initialInteractionId={composeInteractionId} />
        )}
        {view === "tutorial" && <Tutorial />}
      </main>
    </div>
  );
}
