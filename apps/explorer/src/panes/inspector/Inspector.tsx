import { exportPathFor, scopeOf, technologiesOf, technologyUse, typeOfId, type Engagement, type Exchange, type Graph, type Interaction, type LintFinding, type Observation, type Reference, type SchemaError, type Technology } from "@wasms/core";
import { Check, Copy, Flag, GitCompare, Maximize2, Plus } from "lucide-react";
import { openAddObservation, openAddParameter, openEvidenceDiff, openRaiseFinding } from "../../dialogs/lazy";
import { CheckField, SelectField, setField, TextField, useWritable } from "../../editors/fields";
import { DISPOSITIONS, evidenceRefs, groupsOf, SAFETY } from "../../model/vocab";
import { FINDING_STATUS, type Doc } from "../../model/edit";
import { useEffect, useState, type ReactNode } from "react";
import { DispositionMark, LevelBadge, Method, SeverityBadge } from "../../components/badges";
import { EmptyState, ObjectLink, TypeIcon } from "../../components/objects";
import { TYPE_META } from "../../design/objectTypes";
import { nameOf, objectOf, operationOf } from "../../model/describe";
import { appHref, useRoute } from "../../routing";
import { useEngagement } from "../../store/engagement";
import { useExplorer, type LoadedApp } from "../../store/explorer";
import { evidenceIn } from "./evidence";
import { HistoryTab } from "./History";

/** History appears for applications in a store, which records every revision (M5 S2). */
const TABS = ["Summary", "Relations", "Validation", "Evidence", "History", "JSON"] as const;
type Tab = (typeof TABS)[number];

/**
 * The selected object (plan 4.4). Small, frequent edits happen inline in the
 * Summary; drawers add an Observation, a parameter or a Finding; deep edits go
 * to the expanded editor. With `id`, shows that object instead of the selection.
 */
export function Inspector({ id: fixedId, expanded = false }: { id?: string; expanded?: boolean }) {
  const route = useRoute();
  const app = useExplorer((s) => s.app);
  const byId = useExplorer((s) => s.validation.byId);
  const unsaved = useExplorer((s) => s.unsaved);
  const [tab, setTab] = useState<Tab>("Summary");
  const sel = fixedId ?? (route.page === "app" || route.page === "glossary" ? route.query.sel : undefined);
  if (!app) return <EmptyState>No application is open.</EmptyState>;
  const { graph } = app;
  // With nothing selected, show the Application itself.
  const id = sel ? (graph.has(sel) ? sel : undefined) : graph.application?.id;
  if (!id) return <EmptyState>{sel ? `${sel} is not in this application.` : "Select an object to inspect it."}</EmptyState>;
  const type = typeOfId(id)!;
  const findings = validationFor(graph, id, byId);
  const tabs = TABS.filter((t) => t !== "History" || !!app.backend.history);
  const current = tabs.includes(tab) ? tab : "Summary";

  return (
    <div className={`inspector${expanded ? " expanded" : ""}`}>
      <header className="inspector-header">
        <div className="inspector-title">
          <TypeIcon id={id} size={16} />
          <div>
            <h2>
              {nameOf(graph, id)}
              {unsaved.has(graph.observation(id)?.interaction.id ?? id) && (
                <span className="unsaved-dot" title="Unsaved changes" aria-label="Unsaved changes" />
              )}
            </h2>
            <span className="muted">{TYPE_META[type].label}</span> <CopyId id={id} />
          </div>
        </div>
        {!expanded && route.page === "app" && (
          <a className="icon-btn" href={appHref(route.slug, "object", [id], { sel: id })} title="Open the expanded view" aria-label="Open the expanded view">
            <Maximize2 size={14} />
          </a>
        )}
      </header>
      <div className="tabs" role="tablist" aria-label="Inspector">
        {tabs.map((t) => (
          <button key={t} role="tab" aria-selected={current === t} className={current === t ? "on" : ""} onClick={() => setTab(t)}>
            {t}
            {t === "Validation" && <ValidationCount id={id} findings={findings} />}
          </button>
        ))}
      </div>
      <div className="tab-body" role="tabpanel" aria-label={current}>
        {current === "Summary" && <Summary graph={graph} id={id} source={graph.sourceOf(id)} />}
        {current === "Relations" && <Relations graph={graph} id={id} />}
        {current === "Validation" && <ValidationTab id={id} findings={findings} />}
        {current === "Evidence" && <EvidenceTab key={id} app={app} id={id} />}
        {current === "History" && <HistoryTab key={id} app={app} id={id} />}
        {current === "JSON" && <pre className="json">{JSON.stringify(objectOf(graph, id), null, 2)}</pre>}
      </div>
    </div>
  );
}

function CopyId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="id-chip"
      title="Copy id"
      onClick={() => {
        void navigator.clipboard?.writeText(id);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
    >
      <span className="mono">{id}</span>
      {copied ? <Check size={12} /> : <Copy size={12} />}
    </button>
  );
}

/** Validation results for an object. An Observation's results are its Interaction's under its own path. */
function validationFor(graph: Graph, id: string, byId: Map<string, LintFinding[]>): LintFinding[] {
  const obs = graph.observation(id);
  if (!obs) return byId.get(id) ?? [];
  const index = obs.interaction.observations!.indexOf(obs.observation);
  return (byId.get(obs.interaction.id) ?? []).filter((f) => f.path?.startsWith(`/observations/${index}/`) || f.path === `/observations/${index}`);
}

/** A labelled value; `term` is the Glossary entry or field shown when the label is hovered (plan 9). */
function Field({ label, term, children }: { label: string; term?: string; children: ReactNode }) {
  if (children === undefined || children === null || children === "") return null;
  return (
    <>
      <dt data-term={term}>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

function Summary({ graph, id, source }: { graph: Graph; id: string; source?: string }) {
  const writable = useWritable();
  const engagement = useEngagement(graph);
  const obj = objectOf(graph, id) as Record<string, unknown> & { description?: string; provenance?: { origin: string; verified: boolean; confidence: number } };
  const type = typeOfId(id);
  /** The hover definition of one of this type's fields. */
  const f = (name: string) => `field.${type}.${name}`;
  const set = (path: string[], value: unknown, label?: string) => setField(id, path, value, label);
  // A value, or its inline editor when the application is writable; read-only rows with no value stay hidden.
  const ed = (view: ReactNode, edit: () => ReactNode) => (writable ? edit() : view);
  const links = (ids: unknown) => (Array.isArray(ids) && ids.length ? ids.map((r) => <ObjectLink key={String(r)} graph={graph} id={String(r)} />) : undefined);
  const link = (ref: unknown) => (typeof ref === "string" ? <ObjectLink graph={graph} id={ref} /> : undefined);
  let specific: ReactNode = null;
  let tools: ReactNode = null;
  if (type === "interaction") {
    const i = obj as unknown as Interaction;
    const { verb, target } = operationOf(i);
    const groups = groupsOf(graph);
    const scope = engagement && scopeOf(graph, engagement, i);
    const uses = technologiesOf(graph, i);
    const withEvidence = (i.observations ?? []).filter((o) => evidenceRefs(o as unknown as Doc).length).length;
    specific = (
      <>
        <Field label="Operation" term={f("representation")}>
          <Method verb={verb} /> <span className="mono">{target}</span>
        </Field>
        <Field label="Interface" term={f("interfaceRef")}>{link(i.interfaceRef)}</Field>
        <Field label="Protocol" term={f("protocol")}>{i.protocol}</Field>
        <Field label="Safety" term={"concept.safety"}>
          {ed(i.safety, () => <SelectField label="Safety" value={i.safety} empty="not set" options={SAFETY} onChange={(v) => set(["safety"], v, "Set safety")} />)}
        </Field>
        {writable && (
          <Field label="Fuzzing" term={f("doNotFuzz")}>
            <CheckField label="Do not fuzz" checked={i.doNotFuzz === true} onChange={(v) => set(["doNotFuzz"], v || undefined, v ? "Exclude from fuzzing" : "Allow fuzzing")} />
          </Field>
        )}
        <Field label="Group" term={f("group")}>
          {ed(i.group, () => <TextField label="Group" value={i.group} options={groups} onCommit={(v) => set(["group"], v.trim(), "Set group")} />)}
        </Field>
        {scope && (
          <Field label="Scope" term={"type.engagement"}>
            {scope.inScope ? "In scope" : `Out of scope${scope.reason ? `: ${scope.reason}` : ""}`} <span className="muted">· {engagement!.name}</span>
          </Field>
        )}
        <Field label="Observations" term={f("observations")}>{i.observations?.length ?? 0}</Field>
        <Field label="Controls" term={"type.control"}>{links(graph.activeControls(i).map((c) => c.id))}</Field>
        <Field label="Technologies" term={"type.technology"}>
          {uses.length > 0 &&
            uses.map((u) => (
              <div key={u.technology.id}>
                <ObjectLink graph={graph} id={u.technology.id} /> {(u.basis === "seen" || u.parameters) && <span className="muted">· {u.basis === "seen" ? "seen here" : u.parameters!.join(", ")}</span>}
              </div>
            ))}
        </Field>
        <Field label="Findings" term={"type.finding"}>{links(graph.findingsFor(i.id).map((f) => f.id))}</Field>
      </>
    );
    if (writable)
      tools = (
        <>
          <button className="btn small" onClick={() => openAddObservation(id)}>
            <Plus size={12} /> Observation
          </button>
          {(i.protocol === "rest" || i.protocol === "document") && (
            <button className="btn small" onClick={() => openAddParameter(id)}>
              <Plus size={12} /> Parameter
            </button>
          )}
          <button className="btn small" onClick={() => openRaiseFinding(id)}>
            <Flag size={12} /> Raise Finding
          </button>
          {withEvidence >= 2 && (
            <button className="btn small" onClick={() => openEvidenceDiff(id)}>
              <GitCompare size={12} /> Compare evidence
            </button>
          )}
        </>
      );
  } else if (type === "observation") {
    const o = obj as unknown as Observation;
    const interactionId = graph.observation(id)!.interaction.id;
    specific = (
      <>
        <Field label="Interaction" term={"type.interaction"}>{link(interactionId)}</Field>
        <Field label="State" term={"concept.state-and-context"}>{link(o.stateRef)}</Field>
        <Field label="Disposition" term={"concept.disposition"}>
          {ed(<DispositionMark value={o.disposition} />, () => <SelectField label="Disposition" value={o.disposition} empty="not set" options={DISPOSITIONS} onChange={(v) => set(["disposition"], v, "Set disposition")} />)}
        </Field>
        <Field label="Status" term={f("response")}>
          {ed(o.response?.status, () => <TextField label="Response status" type="number" className="narrow" value={o.response?.status} onCommit={(v) => set(["response", "status"], v ? Number(v) : undefined, "Set status")} />)}
        </Field>
        <Field label="Contexts" term={"concept.state-and-context"}>{links(o.contextRefs)}</Field>
      </>
    );
    if (writable)
      tools = (
        <>
          <button className="btn small" onClick={() => openEvidenceDiff(interactionId, id)}>
            <GitCompare size={12} /> Compare evidence
          </button>
          <button className="btn small" onClick={() => openRaiseFinding(id)}>
            <Flag size={12} /> Raise Finding
          </button>
        </>
      );
  } else if (type === "state") {
    specific = (
      <>
        <Field label="Principal" term={f("principalRef")}>{link(obj.principalRef)}</Field>
        <Field label="Roles" term={f("roleRefs")}>{links(obj.roleRefs)}</Field>
        <Field label="Auth Scheme" term={f("authSchemeRef")}>{link(obj.authSchemeRef)}</Field>
        <Field label="Established by" term={"concept.session"}>{link((obj.establishedBy as { workflowRef?: string } | undefined)?.workflowRef)}</Field>
      </>
    );
  } else if (type === "finding") {
    const kind = obj.kind === "vulnerability" ? "vulnerability" : "behavior";
    specific = (
      <>
        <Field label="Kind" term={f("kind")}>{String(obj.kind ?? "")}</Field>
        <Field label="Severity" term={f("severity")}>
          {kind === "vulnerability" && writable ? (
            <SelectField label="Severity" value={obj.severity as string} options={["critical", "high", "medium", "low", "info"]} onChange={(v) => v && set(["severity"], v, "Set severity")} />
          ) : typeof obj.severity === "string" ? (
            <SeverityBadge severity={obj.severity} />
          ) : undefined}
        </Field>
        <Field label="Status" term={f("status")}>
          {ed(String(obj.status ?? ""), () => <SelectField label="Status" value={obj.status as string} options={FINDING_STATUS[kind]} onChange={(v) => v && set(["status"], v, `Set status to ${v}`)} />)}
        </Field>
        <Field label="Code" term={f("code")}>{String(obj.code ?? "")}</Field>
        <Field label="Targets" term={f("targetRefs")}>{links(obj.targetRefs)}</Field>
      </>
    );
  } else if (type === "technology") {
    const t = obj as unknown as Technology;
    const uses = graph.interactions.filter((i) => technologyUse(graph, t, i)?.basis === "applies").length;
    specific = (
      <>
        <Field label="Product" term={f("product")}>
          <span className="mono">{[t.product, t.version].filter(Boolean).join(" ")}</span>
        </Field>
        <Field label="Category" term={f("category")}>{t.category}</Field>
        <Field label="Gave it away" term={f("indicators")}>
          {!!t.indicators?.length &&
            t.indicators.map((n, k) => (
              <div key={k}>
                {n.description} {link(n.seenAtRef)}
              </div>
            ))}
        </Field>
        <Field label="Applies to" term={f("appliesTo")}>
          {t.appliesTo ? `${uses} of ${graph.interactions.length} Interactions` : "Not known yet"}
        </Field>
      </>
    );
  } else if (type === "engagement") {
    const e = obj as unknown as Engagement;
    const left = graph.interactions.filter((i) => !scopeOf(graph, e, i).inScope).length;
    const reasons = (e.outOfScope ?? []).filter((r) => r.reason);
    specific = (
      <>
        <Field label="Dates">{[e.startsOn, e.endsOn].filter(Boolean).join(" to ")}</Field>
        <Field label="Covers">{`${graph.interactions.length - left} of ${graph.interactions.length} Interactions`}</Field>
        <Field label="Left out" term={f("outOfScope")}>
          {reasons.length > 0 && (
            <div>
              {reasons.map((r, n) => (
                <div key={n}>{r.reason}</div>
              ))}
            </div>
          )}
        </Field>
      </>
    );
  } else if (type === "interface") {
    specific = (
      <>
        <Field label="Protocol" term={f("protocol")}>{String(obj.protocol)}</Field>
        <Field label="Target Scope" term={f("targetScopeRef")}>{link(obj.targetScopeRef)}</Field>
        <Field label="Interactions" term={"type.interaction"}>{graph.interactionsOf(id).length}</Field>
      </>
    );
  } else if (type === "targetScope") {
    specific = (
      <>
        <Field label="Base URL" term={f("baseUrl")}>{typeof obj.baseUrl === "string" ? <span className="mono">{obj.baseUrl}</span> : undefined}</Field>
        <Field label="URL pattern" term={f("urlRegex")}>{typeof obj.urlRegex === "string" ? <span className="mono">{obj.urlRegex}</span> : undefined}</Field>
      </>
    );
  } else if (typeof obj.type === "string") {
    specific = <Field label="Type" term={f("type")}>{obj.type}</Field>;
  }
  const p = obj.provenance;
  let file = source;
  if (!file && graph.get(id)) {
    try {
      file = `${exportPathFor(id)} (new)`;
    } catch {
      file = undefined;
    }
  }
  return (
    <>
      {tools && <div className="summary-tools">{tools}</div>}
      <dl className="fields">
        {writable && (
          <Field label="Name" term={f("name")}>
            <TextField label="Name" value={obj.name as string | undefined} placeholder={type === "observation" ? nameOf(graph, id) : undefined} onCommit={(v) => set(["name"], v.trim(), "Rename")} />
          </Field>
        )}
        <Field label="Description" term={f("description")}>
          {ed(obj.description, () => <TextField label="Description" multiline value={obj.description} placeholder="Add a description" onCommit={(v) => set(["description"], v, "Edit description")} />)}
        </Field>
        {specific}
        {p && (
          <Field label="Provenance" term={"concept.provenance"}>
            <span className={p.verified ? "" : "unverified"}>
              {p.origin} · {p.verified ? "verified" : "unverified"} · confidence <span className="mono">{p.confidence}</span>
            </span>
            {writable && !p.verified && (
              <button className="btn small" onClick={() => set(["provenance", "verified"], true, "Mark verified")}>
                Mark verified
              </button>
            )}
          </Field>
        )}
        <Field label="File">{file ? <span className="mono">{file}</span> : undefined}</Field>
      </dl>
    </>
  );
}

function Relations({ graph, id }: { graph: Graph; id: string }) {
  const { outgoing, incoming } = graph.edgesOf(id);
  const group = (refs: Reference[], end: "to" | "from") => {
    const byField = new Map<string, Reference[]>();
    for (const r of refs) (byField.get(r.field) ?? byField.set(r.field, []).get(r.field)!).push(r);
    return [...byField].sort(([a], [b]) => a.localeCompare(b)).map(([field, list]) => (
      <div key={field} className="relation-group">
        <h4>
          <span className="mono">{field}</span> <span className="muted num">{list.length}</span>
          {list[0]!.kind !== "reference" && <span className="tag">{list[0]!.kind}</span>}
        </h4>
        <ul>
          {list.map((r, i) => (
            <li key={`${r[end]}-${i}`}>
              <ObjectLink graph={graph} id={r[end]} />
              {!r.resolved && <span className="v-error"> missing</span>}
            </li>
          ))}
        </ul>
      </div>
    ));
  };
  return (
    <div className="relations">
      <section>
        <h3>
          Refers to <span className="muted num">{outgoing.length}</span>
        </h3>
        {outgoing.length ? group(outgoing, "to") : <p className="muted">Nothing.</p>}
      </section>
      <section>
        <h3>
          Referred to by <span className="muted num">{incoming.length}</span>
        </h3>
        {incoming.length ? group(incoming, "from") : <p className="muted">Nothing refers to this object.</p>}
      </section>
    </div>
  );
}

/**
 * Schema errors of an unsaved change, checked at once on the main thread, for the
 * object itself (an Observation's, not its Interaction's). Once the worker has
 * validated the change they are among its results, so they are not repeated.
 */
function usePendingSchemaErrors(id: string): SchemaError[] {
  const graph = useExplorer((s) => s.app?.graph);
  const done = useExplorer((s) => s.validation.status === "done");
  const found = graph?.observation(id);
  const owner = found?.interaction.id ?? id;
  const errors = useExplorer((s) => s.schemaErrors.get(owner));
  if (done || !errors) return [];
  if (!found) return errors;
  const prefix = `/observations/${(found.interaction.observations ?? []).findIndex((o) => o.id === id)}`;
  return errors.filter((e) => e.path === prefix || e.path.startsWith(`${prefix}/`));
}

function ValidationCount({ id, findings }: { id: string; findings: LintFinding[] }) {
  const count = findings.length + usePendingSchemaErrors(id).length;
  return count > 0 ? <span className="num">{count}</span> : null;
}

function ValidationTab({ id, findings }: { id: string; findings: LintFinding[] }) {
  const writable = useWritable();
  const schema = usePendingSchemaErrors(id);
  if (!findings.length && !schema.length) return <p className="muted">No validation results for this object.</p>;
  return (
    <ul className="finding-list">
      {schema.map((e, i) => (
        <li key={`s${i}`}>
          <LevelBadge level="error" /> <span className="mono">schema</span>
          <p>{e.message}</p>
          <small className="mono muted">{e.path || "/"} · unsaved change</small>
        </li>
      ))}
      {findings.map((f, i) => (
        <li key={i}>
          <LevelBadge level={f.level} />{" "}
          <span className="mono" data-term={`rule.${f.rule}`}>
            {f.rule}
          </span>
          <p>{f.message}</p>
          {f.path && <small className="mono muted">{f.path}</small>}
          {writable && (
            <button className="btn small" onClick={() => openRaiseFinding(id, f)} title="Raise a Finding from this result">
              <Flag size={12} /> Raise Finding
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function EvidenceTab({ app, id }: { app: LoadedApp; id: string }) {
  const hashes = evidenceIn(objectOf(app.graph, id));
  const [open, setOpen] = useState<string | undefined>(hashes[0]);
  if (!hashes.length) return <p className="muted">No evidence is linked to this object.</p>;
  return (
    <div className="evidence">
      <ul className="evidence-list">
        {hashes.map((h) => (
          <li key={h}>
            <button className={open === h ? "link on" : "link"} onClick={() => setOpen(h)} title={h}>
              <span className="mono">{h.slice(7, 19)}…</span>
            </button>
            {!app.evidence.includes(h) && <span className="v-error"> not stored</span>}
          </li>
        ))}
      </ul>
      {open && <ExchangeView app={app} hash={open} />}
    </div>
  );
}

/** Loads one exchange from the backend when shown; nothing is cached in the store. */
function ExchangeView({ app, hash }: { app: LoadedApp; hash: string }) {
  const [exchange, setExchange] = useState<Exchange | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setExchange(undefined);
    app.backend.getExchange(app.summary.slug, hash).then(
      (e) => live && setExchange(e ?? null),
      () => live && setExchange(null),
    );
    return () => {
      live = false;
    };
  }, [app, hash]);
  if (exchange === undefined) return <p className="muted">Loading exchange…</p>;
  if (exchange === null) return <p className="v-error">This exchange is not stored with the application.</p>;
  const { request, response } = exchange.entry;
  return (
    <div className="exchange">
      <p className="mono">
        <Method verb={request.method} /> {request.url}
      </p>
      <dl className="fields">
        <Field label="Status">{response ? <span className="mono">{response.status}</span> : undefined}</Field>
        <Field label="Started">{exchange.entry.startedDateTime}</Field>
        <Field label="Wire record">{exchange.wireRef ? <span className="mono">{exchange.wireRef.slice(0, 19)}…</span> : undefined}</Field>
        <Field label="Batch">{exchange.batch ? `${exchange.batch.strategy} · ${exchange.batch.position ?? "?"}/${exchange.batch.size ?? "?"}` : undefined}</Field>
      </dl>
      <h4>Request headers</h4>
      <pre className="http">{request.headers.map((h) => `${h.name}: ${h.value}`).join("\n")}</pre>
      {request.postData?.text && (
        <>
          <h4>Request body</h4>
          <pre className="http">{request.postData.text}</pre>
        </>
      )}
      {response && (
        <>
          <h4>Response headers</h4>
          <pre className="http">{response.headers.map((h) => `${h.name}: ${h.value}`).join("\n")}</pre>
          {response.content?.text && (
            <>
              <h4>Response body</h4>
              <pre className="http">{response.content.text}</pre>
            </>
          )}
        </>
      )}
    </div>
  );
}
