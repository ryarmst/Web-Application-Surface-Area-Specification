import { expressionsIn, type ExpressionScope, type Graph, type HttpParameter, type ParsedExpression, type RestRepresentation, type ShapeDocument, type State } from "@wasms/core";
import { transformHttpRequest, type JsonValue } from "@wasms/rest-transformer";
import { useEffect, useMemo, useState } from "react";
import { EmptyState } from "../../components/objects";
import { interactionSummary } from "../../model/describe";
import { appHref, navigate } from "../../routing";

function parseInputValue(value: string, kind?: string): JsonValue {
  if (kind === "integer" || kind === "number") {
    const parsed = Number(value);
    return value === "" || Number.isNaN(parsed) ? value : parsed;
  }
  if (kind === "boolean") return value === "true";
  return value;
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

/**
 * Builds the raw HTTP request for an Interaction, Observation and State. The
 * Interaction and Observation are part of the route. Ryan reviews this view
 * separately; E4 adds GraphQL and SOAP through @wasms/materialize (plan 8).
 */
export default function ComposerView({ graph, slug, interactionId, observationId, sel }: { graph: Graph; slug: string; interactionId?: string; observationId?: string; sel?: string }) {
  const interactions = graph.interactions.filter(({ protocol }) => protocol === "rest" || protocol === "document");
  // With no Interaction in the route, follow the selection when it is one.
  const fromSelection = sel ? (graph.observation(sel)?.interaction.id ?? sel) : undefined;
  const interaction = interactions.find((i) => i.id === (interactionId ?? fromSelection)) ?? interactions[0];
  const observations = interaction?.observations ?? [];
  const observation = observations.find(({ id }) => id === observationId);
  const [stateId, setStateId] = useState(observation?.stateRef ?? graph.states[0]?.id ?? "");
  const [values, setValues] = useState<Record<string, JsonValue>>({});
  const [scopeValues, setScopeValues] = useState<Record<string, string>>({});
  const [editedRaw, setEditedRaw] = useState("");

  const go = (intId: string, obsId?: string) => navigate(appHref(slug, "composer", obsId ? [intId, obsId] : [intId], { sel: obsId ?? intId }), { replace: true });

  useEffect(() => setValues({}), [interaction?.id]);
  useEffect(() => {
    if (!graph.get(stateId)) setStateId(graph.states[0]?.id ?? "");
  }, [graph, stateId]);
  useEffect(() => {
    if (observation) setStateId(observation.stateRef);
  }, [observation?.id]);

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
        /* reported by the validator */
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

  if (!interaction || !target) return <EmptyState>This application has no REST or document Interactions to compose.</EmptyState>;
  const parameters = ((interaction.representation as RestRepresentation).parameters ?? []) as HttpParameter[];
  const kindOf = (p: HttpParameter) => p.shape?.kind ?? (p.shapeRef ? (graph.get(p.shapeRef) as ShapeDocument | undefined)?.kind : undefined);

  return (
    <section className="view composer-view" aria-label="Request composer">
      <header className="view-header">
        <h1>Composer</h1>
        <span className="muted">Builds requests only: nothing is sent, and values typed here are not stored.</span>
      </header>
      <div className="composer-layout">
        <form className="composer-controls" onSubmit={(e) => e.preventDefault()}>
          <label>
            Interaction
            <select value={interaction.id} onChange={(event) => go(event.target.value)}>
              {interactions.map((item) => (
                <option key={item.id} value={item.id}>
                  {interactionSummary(item)} — {item.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Observation
            <select value={observation?.id ?? ""} onChange={(event) => go(interaction.id, event.target.value || undefined)}>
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
            <fieldset>
              <legend>Runtime values</legend>
              {expressions.map(([key]) => (
                <label key={key}>
                  <code>{key}</code>
                  <input
                    type={key.startsWith("$secrets") || key.startsWith("$session") ? "password" : "text"}
                    value={scopeValues[key] ?? ""}
                    placeholder="Leave unresolved or give a test value"
                    onChange={(event) => setScopeValues((current) => ({ ...current, [key]: event.target.value }))}
                  />
                </label>
              ))}
            </fieldset>
          )}
          <fieldset>
            <legend>Parameter overrides</legend>
            {parameters.length === 0 && <p className="muted">No parameters.</p>}
            {parameters.map((parameter) => (
              <label key={`${parameter.in}:${parameter.name}`}>
                <span>
                  {parameter.name} <span className="muted mono">{parameter.in}</span>
                </span>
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
          </fieldset>
        </form>
        <div className="composer-output">
          <div className="request-line">
            <span className="badge method">{result?.request.method}</span>
            <code className="request-url">{result?.request.url}</code>
            <button className="btn" onClick={() => navigator.clipboard.writeText(editedRaw)}>
              Copy raw HTTP
            </button>
          </div>
          {(result?.unresolved.length ?? 0) > 0 && (
            <div className="notice warn">
              <strong>{result?.unresolved.length} unresolved value(s)</strong>
              {result?.unresolved.map((item, index) => (
                <p key={`${item.code}-${item.target}-${index}`}>{item.message}</p>
              ))}
            </div>
          )}
          {(result?.diagnostics.length ?? 0) > 0 && (
            <div className="notice">
              {result?.diagnostics.map((item, index) => (
                <p key={`${item.code}-${index}`}>{item.message}</p>
              ))}
            </div>
          )}
          <label className="raw-editor">
            <span>
              Raw HTTP <span className="muted">· editable; changes here do not modify the model</span>
            </span>
            <textarea value={editedRaw} onChange={(event) => setEditedRaw(event.target.value)} spellCheck={false} />
          </label>
        </div>
      </div>
    </section>
  );
}
