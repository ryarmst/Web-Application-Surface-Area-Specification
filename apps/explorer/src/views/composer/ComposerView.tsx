import { expressionsIn, type ExpressionScope, type Graph, type ParsedExpression, type State } from "@wasms/core";
import type { JsonValue } from "@wasms/rest-transformer";
import { X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { notify } from "../../actions/notice";
import { onObjectContextMenu } from "../../actions/ContextMenu";
import { EmptyState } from "../../components/objects";
import { interactionSummary } from "../../model/describe";
import { useStore } from "zustand";
import { appHref, navigate, useRoute } from "../../routing";
import { layoutStore, useLayout, type ComposerItem } from "../../store/layout";
import { COMPOSABLE, composeRequest } from "./compose";
import { draftStore, NO_DRAFT, type Draft } from "./saved";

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
 * Builds the raw HTTP request for an Interaction, Observation and State: REST
 * and document Interactions through @wasms/rest-transformer, GraphQL and SOAP
 * through @wasms/materialize (plan 8). Starts with nothing open: objects are saved to its
 * list with "Send to Composer", and the open one is part of the route.
 */
export default function ComposerView({ graph, slug, interactionId, observationId }: { graph: Graph; slug: string; interactionId?: string; observationId?: string }) {
  const route = useRoute();
  const all = useLayout((s) => s.composerItems);
  const items = useMemo(() => all.filter((i) => i.slug === slug && graph.has(i.id)), [all, slug, graph]);
  const interaction = graph.interactions.find((i) => i.id === interactionId && COMPOSABLE.has(i.protocol));
  const observations = interaction?.observations ?? [];
  const observation = observations.find(({ id }) => id === observationId);
  const openId = observation?.id ?? interaction?.id;
  const wanted = Number(route.page === "app" ? route.query.item : undefined);
  const item = openId ? (items.find((i) => i.n === wanted && i.id === openId) ?? items.find((i) => i.id === openId)) : undefined;

  // Each item keeps its own State and typed values, so one Interaction can be tried in several ways.
  const draftKey = `${slug}:${item?.n ?? openId}`;
  const draft = useStore(draftStore, (s) => s.drafts[draftKey]) ?? NO_DRAFT;
  const { values, scopeValues } = draft;
  const setValues = (change: (v: Draft["values"]) => Draft["values"]) => draftStore.getState().set(draftKey, (d) => ({ ...d, values: change(d.values) }));
  const setScopeValues = (change: (v: Draft["scopeValues"]) => Draft["scopeValues"]) => draftStore.getState().set(draftKey, (d) => ({ ...d, scopeValues: change(d.scopeValues) }));
  const [looseState, setLooseState] = useState<string>();
  const chosen = item ? item.stateRef : looseState;
  const stateId = [chosen, observation?.stateRef, graph.states[0]?.id].find((id) => id && graph.has(id)) ?? "";
  const setStateId = (id: string) => (item ? layoutStore.getState().updateComposerItem(slug, item.n, { stateRef: id }) : setLooseState(id));
  const [editedRaw, setEditedRaw] = useState("");

  const hrefFor = (id: string, n?: number) => {
    const parent = graph.observation(id)?.interaction.id;
    return appHref(slug, "composer", parent ? [parent, id] : [id], { sel: id, item: n ? String(n) : undefined });
  };
  // Another Observation of the open Interaction takes the open item's place, with that Observation's own State.
  const swap = (id: string) => {
    if (item) layoutStore.getState().updateComposerItem(slug, item.n, { id, stateRef: undefined });
    else setLooseState(undefined);
    navigate(hrefFor(id, item?.n), { replace: true });
  };
  const remove = (gone: ComposerItem) => {
    layoutStore.getState().removeComposerItem(slug, gone.n);
    if (gone.n === item?.n) navigate(appHref(slug, "composer", [], { sel: gone.id }), { replace: true });
  };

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
    if (!interaction) return undefined;
    try {
      return composeRequest(graph, { interaction, observationId: observation?.id, stateId: state?.id, values, scope });
    } catch (err) {
      return err instanceof Error ? err : new Error(String(err));
    }
  }, [interaction, observation, state, values, scope, graph]);
  const request = result instanceof Error ? undefined : result;

  useEffect(() => setEditedRaw(request?.raw ?? ""), [request?.raw]);

  const parameters = request?.parameters ?? [];
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(`Copied ${what}`);
    } catch {
      notify(`Could not copy ${what}`);
    }
  };

  return (
    <section className="view composer-view" aria-label="Request composer">
      <header className="view-header">
        <h1>Composer</h1>
        <span className="muted">Builds requests only: nothing is sent, and values typed here are forgotten on reload.</span>
      </header>
      {!items.length && !interaction ? (
        <EmptyState>Right-click an Interaction or Observation in any view and choose Send to Composer.</EmptyState>
      ) : (
        <div className="composer-layout">
          <div className="composer-controls">
            {items.length > 0 && (
              <nav className="composer-saved" aria-label="Saved requests">
                <h2>
                  Saved <span className="muted mono">{items.length}</span>
                </h2>
                <ul>
                  {items.map((entry) => {
                    const { id, n } = entry;
                    const parent = graph.observation(id);
                    const target = parent?.interaction ?? graph.interactions.find((i) => i.id === id);
                    if (!target) return null;
                    const active = n === item?.n;
                    const state = graph.get(entry.stateRef ?? parent?.observation.stateRef ?? "")?.name;
                    const detail = [state && `as ${state}`, parent ? (parent.observation.name ?? id) : target.name].filter(Boolean).join(" · ");
                    return (
                      <li key={n} className={active ? "active" : ""} onContextMenu={onObjectContextMenu(id)}>
                        <a href={hrefFor(id, n)} aria-current={active ? "true" : undefined}>
                          <span className="composer-number mono">#{n}</span>
                          <span className="mono">{interactionSummary(target)}</span>
                          <small title={detail}>{detail}</small>
                        </a>
                        <button className="icon-btn" aria-label={`Remove #${n} from the Composer`} title="Remove from the Composer" onClick={() => remove(entry)}>
                          <X size={13} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </nav>
            )}
            {interaction && (
              <form className="composer-form" aria-label="Request settings" onSubmit={(e) => e.preventDefault()}>
                <h2>
                  {item && <span className="composer-number mono">#{item.n}</span>} {interaction.name}
                </h2>
                <label>
                  Observation
                  <select value={observation?.id ?? ""} onChange={(event) => swap(event.target.value || interaction.id)}>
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
                    <label key={`${parameter.where}:${parameter.name}`}>
                      <span>
                        {parameter.name} <span className="muted mono">{parameter.where}</span>
                      </span>
                      <input
                        value={String(values[parameter.name] ?? "")}
                        placeholder={parameter.required ? "Required unless the Observation supplies it" : "Optional override"}
                        onChange={(event) =>
                          setValues((current) => {
                            const next = { ...current };
                            if (event.target.value === "") delete next[parameter.name];
                            else next[parameter.name] = parseInputValue(event.target.value, parameter.kind);
                            return next;
                          })
                        }
                      />
                    </label>
                  ))}
                </fieldset>
              </form>
            )}
          </div>
          {!interaction ? (
            <EmptyState>Choose a saved request to build it.</EmptyState>
          ) : !request && !(result instanceof Error) ? (
            <EmptyState>{interaction.name} has no Target Scope with a base URL, so there is no request to build.</EmptyState>
          ) : (
            <div className="composer-output">
              {result instanceof Error && (
                <p className="notice error" role="alert">
                  The request could not be built: {result.message}
                </p>
              )}
              <div className="request-line">
                {request && <span className="badge method">{request.method}</span>}
                <code className="request-url">{request?.url}</code>
                <button className="btn" disabled={!request} onClick={() => void copy(editedRaw, "raw HTTP")}>
                  Copy raw HTTP
                </button>
                <button className="btn" disabled={!request} title="The request as built from the model; edits to the raw text are not included" onClick={() => request && void copy(request.curl, "cURL command")}>
                  Copy as cURL
                </button>
              </div>
              {(request?.unresolved.length ?? 0) > 0 && (
                <div className="notice warn">
                  <strong>{request?.unresolved.length} unresolved value(s)</strong>
                  {request?.unresolved.map((message, index) => (
                    <p key={index}>{message}</p>
                  ))}
                </div>
              )}
              {(request?.diagnostics.length ?? 0) > 0 && (
                <div className="notice">
                  {request?.diagnostics.map((message, index) => (
                    <p key={index}>{message}</p>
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
          )}
        </div>
      )}
    </section>
  );
}
