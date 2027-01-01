import { isProtocolName, typeOfId, type Control, type Disposition, type Graph, type Interaction, type LintFinding, type ObjectType } from "@wasms/core";
import { useMemo, useState, type ReactNode } from "react";
import { notify } from "../actions/notice";
import { Dialog, openDialog } from "../components/Dialog";
import { ObjectLink } from "../components/objects";
import { TYPE_META } from "../design/objectTypes";
import { CheckField, OpenSelectField, ProtocolField, Row, SelectField, TextField } from "../editors/fields";
import { DISPOSITIONS, FINDING_TARGETS, METHODS } from "../model/vocab";
import { RefListPicker, RefPicker } from "../editors/RefPicker";
import { SHAPE_KINDS } from "../editors/ShapeEditor";
import { VocabCombobox } from "../editors/values";
import { nameOf } from "../model/describe";
import { applyDelete, Changeset, CREATABLE, findingFrom, newDocument, newObservation, ownerOf, parseUrl, planDelete, knownTechnology, principalAndState, recordTechnology, setFindingKind, urlRegexFor, type Doc, type TechnologyInput } from "../model/edit";
import { appHref, navigate, parseHash, withSelection } from "../routing";
import { explorerStore, useExplorer } from "../store/explorer";

const select = (id: string | undefined) => navigate(withSelection(parseHash(window.location.hash), id), { replace: true });

function commit(label: string, set: Changeset, selectId?: string): boolean {
  const ok = explorerStore().getState().edit(label, set);
  if (ok && selectId) select(selectId);
  return ok;
}

function Buttons({ onClose, ok, disabled, danger = false }: { onClose(): void; ok: [string, () => void]; disabled?: boolean; danger?: boolean }) {
  return (
    <>
      <span className="spacer" />
      <button className="btn" onClick={onClose}>
        Cancel
      </button>
      <button className={`btn primary${danger ? " danger" : ""}`} disabled={disabled} onClick={ok[1]}>
        {ok[0]}
      </button>
    </>
  );
}

const REPRESENTATIONS: Record<string, Doc> = {
  graphql: { operationType: "query", operationName: "Operation" },
  soap: { operation: "Operation" },
  websocket: { direction: "client-to-server", messageName: "message" },
};

// ----- create -----

export function openCreate(type?: ObjectType, preset: Doc = {}): void {
  openDialog((close) => <CreateDialog initialType={type} preset={preset} onClose={close} />);
}

function CreateDialog({ initialType, preset, onClose }: { initialType?: ObjectType; preset: Doc; onClose(): void }) {
  const graph = useExplorer((s) => s.app?.graph)!;
  const [type, setType] = useState<ObjectType>(initialType ?? "interaction");
  const [name, setName] = useState("");
  const [f, setF] = useState<Doc>(preset);
  const field = (k: string) => f[k] as string | undefined;
  const put = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const iface = field("interfaceRef") ? (graph.get(field("interfaceRef")!) as { protocol?: string } | undefined) : undefined;
  const http = !iface || iface.protocol === "rest" || iface.protocol === "document";

  const missing: string[] = [];
  if (!name.trim() && type !== "interaction" && type !== "technology") missing.push("a name");
  // Typing passes through "https://", which is not a URL yet: nothing here may parse it unguarded.
  const baseUrl = type === "targetScope" ? parseUrl(field("baseUrl")) : undefined;
  if (type === "targetScope" && !(baseUrl && /^https?:$/.test(baseUrl.protocol) && baseUrl.host)) missing.push("a base URL (scheme and host)");
  if (type === "interface" && !field("targetScopeRef")) missing.push("a Target Scope");
  if (type === "interface" && !isProtocolName(field("protocol") ?? "rest")) missing.push("a protocol name such as x-grpc (x-, then lowercase letters, digits and hyphens)");
  if (type === "interaction" && !field("interfaceRef")) missing.push("an Interface");
  if (type === "interaction" && http && !(field("path") ?? "").startsWith("/")) missing.push("a path starting with /");
  if ((type === "authScheme" || type === "control") && !field("type")) missing.push("a type");
  if (type === "control" && !((f.targetScopeRefs as string[] | undefined)?.length)) missing.push("a Target Scope it applies to");
  if (type === "context" && (!field("dimension") || !field("value"))) missing.push("a dimension and value");
  if (type === "finding" && !((f.targetRefs as string[] | undefined)?.length)) missing.push("a target");
  if (type === "technology" && !field("product")) missing.push("a product");
  if (type === "workflow" && !field("stepInteraction")) missing.push("a first step");

  const create = () => {
    const set = new Changeset(graph);
    const n = name.trim();
    let doc: Doc;
    switch (type) {
      case "targetScope": {
        const base = field("baseUrl")!.replace(/\/$/, "");
        doc = newDocument(graph, type, { name: n, baseUrl: base, urlRegex: urlRegexFor(base), scheme: new URL(base).protocol.replace(":", ""), tls: base.startsWith("https:") });
        break;
      }
      case "interface":
        doc = newDocument(graph, type, { name: n, targetScopeRef: field("targetScopeRef"), protocol: field("protocol") ?? "rest" });
        break;
      case "interaction": {
        const protocol = iface?.protocol ?? "rest";
        const method = (field("method") ?? "GET").toUpperCase();
        const representation = http ? { method, path: field("path") } : REPRESENTATIONS[protocol] ?? {};
        doc = newDocument(graph, type, { interfaceRef: field("interfaceRef"), name: n || `${method} ${field("path")}`, protocol, representation });
        break;
      }
      case "authScheme":
        doc = newDocument(graph, type, { name: n, type: field("type") });
        break;
      case "control":
        doc = newDocument(graph, type, { name: n, type: field("type"), appliesTo: { targetScopeRefs: f.targetScopeRefs } });
        break;
      case "technology":
        doc = newDocument(graph, type, { name: n || field("product"), product: field("product") });
        break;
      case "context":
        doc = newDocument(graph, type, { name: n, dimension: field("dimension"), value: field("value") });
        break;
      case "finding":
        doc = { ...findingFrom(graph, { id: (f.targetRefs as string[])[0]! }), name: n, targetRefs: f.targetRefs };
        break;
      case "workflow":
        doc = newDocument(graph, type, { name: n, steps: [{ stepId: "step1", interactionRef: field("stepInteraction") }] });
        break;
      case "shape":
        doc = newDocument(graph, type, { name: n, kind: field("kind") ?? "string" });
        break;
      default:
        doc = newDocument(graph, type, { name: n });
    }
    set.add(doc);
    if (commit(`Create ${TYPE_META[type].label}`, set, String(doc.id))) {
      notify(`Created ${TYPE_META[type].label} ${String(doc.name)}`);
      onClose();
    }
  };

  let specific: ReactNode = null;
  if (type === "targetScope")
    specific = (
      <Row label="Base URL" hint={baseUrl?.host ? `Matches ${urlRegexFor(baseUrl.href)}` : "Scheme and host, e.g. https://api.example.test"}>
        <input aria-label="Base URL" className="mono" value={field("baseUrl") ?? ""} onChange={(e) => put("baseUrl", e.target.value.trim())} />
      </Row>
    );
  else if (type === "interface")
    specific = (
      <>
        <Row label="Target Scope">
          <RefPicker label="Target Scope" types={["targetScope"]} value={field("targetScopeRef")} onChange={(v) => put("targetScopeRef", v)} />
        </Row>
        <Row label="Protocol">
          <ProtocolField live value={field("protocol") ?? "rest"} onChange={(v) => put("protocol", v)} />
        </Row>
      </>
    );
  else if (type === "interaction")
    specific = (
      <>
        <Row label="Interface">
          <RefPicker label="Interface" types={["interface"]} value={field("interfaceRef")} onChange={(v) => put("interfaceRef", v)} />
        </Row>
        {http ? (
          <Row label="Operation">
            <span className="inline">
              <SelectField label="Method" value={field("method") ?? "GET"} options={METHODS} onChange={(v) => put("method", v)} />
              <input aria-label="Path" className="mono grow" placeholder="/orders/{orderId}" value={field("path") ?? ""} onChange={(e) => put("path", e.target.value.trim())} />
            </span>
          </Row>
        ) : (
          <Row label="Operation">
            <span className="muted">Edit the {iface?.protocol} representation in the expanded editor after creating it.</span>
          </Row>
        )}
      </>
    );
  else if (type === "authScheme" || type === "control")
    specific = (
      <>
        <Row label="Type">
          <VocabCombobox label="Type" registry={type === "authScheme" ? "auth-scheme-types" : "control-types"} value={field("type")} onCommit={(v) => put("type", v)} />
        </Row>
        {type === "control" && (
          <Row label="Applies to">
            <RefListPicker label="Target Scopes" types={["targetScope"]} value={(f.targetScopeRefs as string[] | undefined) ?? []} onChange={(v) => put("targetScopeRefs", v)} />
          </Row>
        )}
      </>
    );
  else if (type === "context")
    specific = (
      <>
        <Row label="Dimension">
          <VocabCombobox label="Dimension" registry="context-dimensions" value={field("dimension")} onCommit={(v) => put("dimension", v)} />
        </Row>
        <Row label="Value">
          <input aria-label="Value" value={field("value") ?? ""} onChange={(e) => put("value", e.target.value)} />
        </Row>
      </>
    );
  else if (type === "finding")
    specific = (
      <Row label="Targets">
        <RefListPicker label="Targets" types={FINDING_TARGETS} value={(f.targetRefs as string[] | undefined) ?? []} onChange={(v) => put("targetRefs", v)} />
      </Row>
    );
  else if (type === "technology")
    specific = (
      <Row label="Product">
        <VocabCombobox label="Product" registry="technologies" value={field("product")} onCommit={(v) => put("product", v)} />
      </Row>
    );
  else if (type === "workflow")
    specific = (
      <Row label="First step">
        <RefPicker label="First step Interaction" types={["interaction"]} value={field("stepInteraction")} onChange={(v) => put("stepInteraction", v)} />
      </Row>
    );
  else if (type === "shape")
    specific = (
      <Row label="Kind">
        <SelectField label="Kind" value={field("kind") ?? "string"} options={SHAPE_KINDS} onChange={(v) => put("kind", v)} />
      </Row>
    );
  else if (type === "state")
    specific = (
      <Row label="">
        <button className="link muted" onClick={() => {
            onClose();
            openPrincipalState();
          }}
        >
          Creating a signed-in user? Create the Principal and its State together…
        </button>
      </Row>
    );

  return (
    <Dialog
      title={`New ${TYPE_META[type].label}`}
      onClose={onClose}
      footer={
        <>
          {missing.length > 0 && <span className="muted">Needs {missing.join(", ")}.</span>}
          <Buttons onClose={onClose} ok={["Create", create]} disabled={missing.length > 0} />
        </>
      }
    >
      <dl className="fields form">
        <Row label="Type">
          <SelectField label="Type" value={type} options={CREATABLE.map((t) => ({ value: t, label: TYPE_META[t].label }))} onChange={(v) => v && setType(v as ObjectType)} />
        </Row>
        <Row label="Name">
          <input
            aria-label="Name"
            autoFocus
            value={name}
            placeholder={type === "interaction" ? "Defaults to the method and path" : type === "technology" ? "Defaults to the product" : ""}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !missing.length && create()}
          />
        </Row>
        {specific}
      </dl>
    </Dialog>
  );
}

// ----- delete -----

export function openDelete(ids: string[]): void {
  openDialog((close) => <DeleteDialog ids={ids} onClose={close} />);
}

function DeleteDialog({ ids, onClose }: { ids: string[]; onClose(): void }) {
  const graph = useExplorer((s) => s.app?.graph)!;
  const [cascade, setCascade] = useState(true);
  const [dependents, setDependents] = useState(true);
  const [clean, setClean] = useState(true);
  const plan = useMemo(() => planDelete(graph, ids, { cascade, dependents }), [graph, ids, cascade, dependents]);
  const blocked = ids.some((id) => typeOfId(id) === "application");
  const title = ids.length === 1 ? `Delete ${nameOf(graph, ids[0]!)}?` : `Delete ${ids.length} objects?`;
  const run = () => {
    const set = applyDelete(graph, plan, { cascade, dependents, clean });
    if (commit(ids.length === 1 ? `Delete ${nameOf(graph, ids[0]!)}` : `Delete ${ids.length} objects`, set)) {
      // The expanded view of a deleted object has nothing left to show: go back to the table.
      const route = parseHash(window.location.hash);
      if (route.page === "app" && route.view === "object" && ids.some((id) => route.args[0] === id || ownerOf(graph, route.args[0] ?? "") === id)) navigate(appHref(route.slug, "surface"));
      else select(undefined);
      notify(`${ids.length === 1 ? `Deleted ${nameOf(graph, ids[0]!)}` : `Deleted ${ids.length} objects`} · Ctrl+Z undoes it`);
      onClose();
    }
  };
  const refList = (refs: typeof plan.broken) => (
    <ul className="ref-impact">
      {refs.slice(0, 50).map((r, i) => (
        <li key={i}>
          <ObjectLink graph={graph} id={r.from} /> <span className="mono muted">{r.field}</span> → <span className="muted">{nameOf(graph, r.to)}</span>
        </li>
      ))}
      {refs.length > 50 && <li className="muted">and {refs.length - 50} more</li>}
    </ul>
  );
  return (
    <Dialog title={title} onClose={onClose} footer={<Buttons onClose={onClose} ok={["Delete", run]} disabled={blocked} danger />}>
      {blocked ? (
        <p className="v-error">The Application cannot be deleted here. Delete the whole application from the Applications page.</p>
      ) : (
        <div className="delete-impact">
          {ids.length > 1 && (
            <ul className="ref-impact">
              {ids.slice(0, 20).map((id) => (
                <li key={id}>
                  <ObjectLink graph={graph} id={id} />
                </li>
              ))}
              {ids.length > 20 && <li className="muted">and {ids.length - 20} more</li>}
            </ul>
          )}
          {plan.contained.length > 0 && (
            <CheckField label={`Also delete the ${plan.contained.length} ${plan.contained.length === 1 ? "object" : "objects"} inside (${summarise(graph, plan.contained)})`} checked={cascade} onChange={setCascade} />
          )}
          {plan.dependents.length > 0 && <CheckField label={`Also delete the ${plan.dependents.length} Observations made as this State`} checked={dependents} onChange={setDependents} />}
          {plan.cleanable.length > 0 && (
            <>
              <CheckField label={`Remove ${plan.cleanable.length} ${plan.cleanable.length === 1 ? "reference" : "references"} to it from other objects`} checked={clean} onChange={setClean} />
              {refList(plan.cleanable)}
            </>
          )}
          {plan.broken.length > 0 && (
            <>
              <p className="v-mapped">
                {plan.broken.length} required {plan.broken.length === 1 ? "reference" : "references"} will point at nothing (WASMS-L002) until you change {plan.broken.length === 1 ? "it" : "them"}:
              </p>
              {refList(plan.broken)}
            </>
          )}
          {!plan.contained.length && !plan.cleanable.length && !plan.broken.length && !plan.dependents.length && <p className="muted">Nothing else refers to {ids.length === 1 ? "it" : "them"}.</p>}
          <p className="muted">You can undo this until you leave the page.</p>
        </div>
      )}
    </Dialog>
  );
}

function summarise(graph: Graph, ids: string[]): string {
  const counts = new Map<string, number>();
  for (const id of ids) {
    const t = typeOfId(id);
    if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return [...counts].map(([t, n]) => `${n} ${n === 1 ? TYPE_META[t as ObjectType].label : TYPE_META[t as ObjectType].plural}`).join(", ");
}

// ----- Principal and State -----

export function openPrincipalState(principalId?: string): void {
  openDialog((close) => <PrincipalStateDialog principalId={principalId} onClose={close} />);
}

function PrincipalStateDialog({ principalId, onClose }: { principalId?: string; onClose(): void }) {
  const graph = useExplorer((s) => s.app?.graph)!;
  const principal = principalId ? (graph.get(principalId) as { name: string; roleRefs?: string[] } | undefined) : undefined;
  const [principalName, setPrincipalName] = useState(principal?.name ?? "");
  const [username, setUsername] = useState("");
  const [stateName, setStateName] = useState(principal ? `Signed in as ${principal.name}` : "");
  const [roles, setRoles] = useState<string[]>(principal?.roleRefs ?? []);
  const schemes = graph.all("authScheme");
  const [authScheme, setAuthScheme] = useState<string | undefined>(schemes.length === 1 ? schemes[0]!.id : undefined);
  const scheme = authScheme ? (graph.get(authScheme) as { loginWorkflowRef?: string } | undefined) : undefined;
  // Follows the Auth Scheme's login Workflow until the user picks or clears one.
  const [chosenWorkflow, setWorkflow] = useState<{ value?: string }>();
  const workflow = chosenWorkflow ? chosenWorkflow.value : scheme?.loginWorkflowRef;
  const explicit = graph.interfaces.filter((i) => i.applicableStateRefs?.length);
  const [interfaces, setInterfaces] = useState<string[]>([]);
  const effectiveState = stateName.trim() || (principalName.trim() ? `Signed in as ${principalName.trim()}` : "");
  const ok = !!effectiveState && (!!principalId || !!principalName.trim());
  const create = () => {
    const { changes, stateId } = principalAndState(graph, { principalId, principalName: principalName.trim(), username: username.trim() || undefined, stateName: effectiveState, roleRefs: roles, authSchemeRef: authScheme, workflowRef: workflow, interfaces });
    if (commit(principalId ? "Create a State" : "Create a Principal and State", changes, stateId)) {
      notify(`Created ${effectiveState}`);
      onClose();
    }
  };
  return (
    <Dialog title={principalId ? `New State for ${principal?.name}` : "New Principal and State"} onClose={onClose} footer={<Buttons onClose={onClose} ok={["Create", create]} disabled={!ok} />}>
      <dl className="fields form">
        {!principalId && (
          <>
            <Row label="Principal">
              <input aria-label="Principal name" autoFocus placeholder="e.g. Customer B" value={principalName} onChange={(e) => setPrincipalName(e.target.value)} />
            </Row>
            <Row label="Username">
              <input aria-label="Username" value={username} onChange={(e) => setUsername(e.target.value)} />
            </Row>
          </>
        )}
        <Row label="State">
          <input aria-label="State name" placeholder={principalName ? `Signed in as ${principalName}` : "e.g. Signed in as Customer B"} value={stateName} onChange={(e) => setStateName(e.target.value)} />
        </Row>
        <Row label="Roles">
          <RefListPicker label="Roles" types={["role"]} value={roles} onChange={setRoles} />
        </Row>
        <Row label="Auth Scheme">
          <SelectField label="Auth Scheme" value={authScheme} empty="none" options={schemes.map((s) => ({ value: s.id, label: s.name }))} onChange={setAuthScheme} />
        </Row>
        <Row label="Established by">
          <RefPicker label="Login Workflow" types={["workflow"]} value={workflow} onChange={(v) => setWorkflow({ value: v })} />
        </Row>
        {explicit.length > 0 && (
          <Row label="Applies on" hint="These Interfaces list their States explicitly; the others apply to every State.">
            <span className="stack">
              {explicit.map((i) => (
                <CheckField key={i.id} label={i.name} checked={interfaces.includes(i.id)} onChange={(on) => setInterfaces(on ? [...interfaces, i.id] : interfaces.filter((x) => x !== i.id))} />
              ))}
            </span>
          </Row>
        )}
      </dl>
      <p className="muted">The Principal's credentials stay outside the model: set a secret handle on the Principal later.</p>
    </Dialog>
  );
}

// ----- Finding -----

/** What a quick fix fills in on top of the usual prefill (an analysis rule's kind, code and targets). */
export interface FindingPreset {
  kind?: "behavior" | "vulnerability";
  code?: string;
  targetRefs?: string[];
}

/** Raises a Finding from an object or a validation result, prefilled (plan 6, item 4). */
export function openRaiseFinding(id: string, result?: Pick<LintFinding, "rule" | "message">, preset?: FindingPreset): void {
  openDialog((close) => <RaiseFinding id={id} result={result} preset={preset} onClose={close} />);
}

function RaiseFinding({ id, result, preset, onClose }: { id: string; result?: Pick<LintFinding, "rule" | "message">; preset?: FindingPreset; onClose(): void }) {
  const graph = useExplorer((s) => s.app?.graph)!;
  const [doc, setDoc] = useState<Doc>(() => {
    const draft = findingFrom(graph, { id, result });
    if (preset?.kind) setFindingKind(draft, preset.kind);
    if (preset?.code) draft.code = preset.code;
    if (preset?.targetRefs?.length) draft.targetRefs = preset.targetRefs;
    return draft;
  });
  const put = (k: string, v: unknown) => setDoc((d) => {
      const next = { ...d };
      if (v === undefined || v === "") delete next[k];
      else next[k] = v;
      return next;
    });
  const vulnerability = doc.kind === "vulnerability";
  const create = () => {
    const set = new Changeset(graph).add(doc);
    if (commit("Raise a Finding", set, String(doc.id))) {
      notify(`Raised ${String(doc.name)}`);
      onClose();
    }
  };
  return (
    <Dialog drawer title="Raise a Finding" onClose={onClose} footer={<Buttons onClose={onClose} ok={["Raise Finding", create]} disabled={!String(doc.name ?? "").trim()} />}>
      <dl className="fields form">
        <Row label="Name">
          <input aria-label="Name" autoFocus value={String(doc.name ?? "")} onChange={(e) => put("name", e.target.value)} />
        </Row>
        <Row label="Kind">
          <SelectField
            label="Kind"
            value={String(doc.kind)}
            options={["behavior", "vulnerability"]}
            onChange={(v) =>
              setDoc((d) => {
                const next: Doc = { ...d };
                setFindingKind(next, v === "vulnerability" ? "vulnerability" : "behavior");
                return next;
              })
            }
          />
        </Row>
        {vulnerability && (
          <Row label="Severity">
            <SelectField label="Severity" value={String(doc.severity)} options={["critical", "high", "medium", "low", "info"]} onChange={(v) => put("severity", v)} />
          </Row>
        )}
        <Row label="Code">
          <VocabCombobox label="Code" registry="finding-codes" value={doc.code as string | undefined} onCommit={(v) => put("code", v)} />
        </Row>
        <Row label="Targets">
          <RefListPicker label="Targets" types={FINDING_TARGETS} value={(doc.targetRefs as string[]) ?? []} onChange={(v) => put("targetRefs", v)} />
        </Row>
        {!vulnerability && (
          <Row label="Behaviour">
            <textarea aria-label="Behaviour" rows={4} value={String(doc.state ?? "")} onChange={(e) => put("state", e.target.value)} />
          </Row>
        )}
        <Row label="Evidence">
          <span className="mono muted">{((doc.evidence as string[] | undefined) ?? []).map((h) => `${h.slice(7, 19)}…`).join(", ") || "none"}</span>
        </Row>
      </dl>
    </Dialog>
  );
}

// ----- Technology -----

/** Records what an object gave away (`seenAt`), or the product a Control is. */
export function openRecordTechnology(from: { seenAt?: string; control?: string }): void {
  openDialog((close) => <RecordTechnology {...from} onClose={close} />);
}

function RecordTechnology({ seenAt, control, onClose }: { seenAt?: string; control?: string; onClose(): void }) {
  const graph = useExplorer((s) => s.app?.graph)!;
  const [product, setProduct] = useState<string>();
  const [version, setVersion] = useState("");
  const [category, setCategory] = useState<string>();
  const [indicator, setIndicator] = useState("");
  const [reach, setReach] = useState<string | undefined>("interaction");
  const interaction = seenAt ? (graph.observation(seenAt)?.interaction ?? (graph.get(seenAt) as Interaction)) : undefined;
  const iface = interaction && graph.interfaceOf(interaction);
  const known = product ? knownTechnology(graph, product, version.trim() || undefined) : undefined;
  const missing = [!product && "a product", seenAt && !indicator.trim() && "what gave it away"].filter(Boolean);
  const appliesTo = (): TechnologyInput["appliesTo"] => {
    if (control) {
      const { targetScopeRefs, interfaceRefs, interactionRefs } = (graph.get(control) as Control).appliesTo;
      return { targetScopeRefs, interfaceRefs, interactionRefs };
    }
    if (!interaction || !reach) return undefined;
    return reach === "interface" ? { interfaceRefs: [interaction.interfaceRef] } : { interactionRefs: [interaction.id] };
  };
  const save = () => {
    const { changes, id } = recordTechnology(graph, { product: product!, version: version.trim() || undefined, category, indicator: indicator.trim() || undefined, seenAt, appliesTo: appliesTo(), control });
    if (commit(known ? `Add to ${known.name}` : "Record a Technology", changes, control ?? id)) {
      notify(known ? `Added to ${known.name}` : `Recorded ${product}`);
      onClose();
    }
  };
  return (
    <Dialog
      drawer
      title="Record a Technology"
      onClose={onClose}
      footer={
        <>
          {missing.length > 0 && <span className="muted">Needs {missing.join(" and ")}.</span>}
          <Buttons onClose={onClose} ok={[known ? `Add to ${known.name}` : "Record Technology", save]} disabled={missing.length > 0} />
        </>
      }
    >
      <dl className="fields form">
        <Row label="Product">
          <VocabCombobox label="Product" registry="technologies" value={product} onCommit={setProduct} />
        </Row>
        <Row label="Version">
          <input aria-label="Version" className="mono" placeholder={known?.version ?? "If known, e.g. 2.15.2"} value={version} onChange={(e) => setVersion(e.target.value)} />
        </Row>
        {!known?.category && (
          <Row label="Category">
            <VocabCombobox label="Category" registry="technology-categories" value={category} onCommit={setCategory} />
          </Row>
        )}
        {seenAt && (
          <>
            <Row label="Seen at">
              <ObjectLink graph={graph} id={seenAt} />
            </Row>
            <Row label="Gave it away">
              <textarea aria-label="What gave it away" rows={3} placeholder="e.g. A stack trace names com.fasterxml.jackson.core" value={indicator} onChange={(e) => setIndicator(e.target.value)} />
            </Row>
            <Row label="Applies to">
              <SelectField
                label="Applies to"
                value={reach}
                empty="Not known yet"
                options={[{ value: "interaction", label: "This Interaction" }, ...(iface ? [{ value: "interface", label: `Everything on ${iface.name}` }] : [])]}
                onChange={setReach}
              />
            </Row>
          </>
        )}
      </dl>
      {known && <p className="muted">{known.name} is already recorded. This adds to it.</p>}
    </Dialog>
  );
}

// ----- Observation and parameter drawers -----

export function openAddObservation(interactionId: string, stateRef?: string, disposition?: Disposition): void {
  openDialog((close) => <AddObservation interactionId={interactionId} stateRef={stateRef} disposition={disposition} onClose={close} />);
}

function AddObservation({ interactionId, stateRef: initial, disposition: preset, onClose }: { interactionId: string; stateRef?: string; disposition?: Disposition; onClose(): void }) {
  const graph = useExplorer((s) => s.app?.graph)!;
  const interaction = graph.get(interactionId) as Interaction;
  const tested = new Set((interaction.observations ?? []).map((o) => o.stateRef));
  const [stateRef, setStateRef] = useState(initial ?? graph.states.find((s) => !tested.has(s.id))?.id ?? graph.states[0]?.id);
  const [disposition, setDisposition] = useState<string | undefined>(preset);
  const [status, setStatus] = useState("");
  const create = () => {
    const obs = newObservation({
      name: nameOf(graph, stateRef!),
      stateRef,
      ...(status ? { response: { status: Number(status) } } : {}),
      ...(disposition ? { disposition: disposition as Disposition } : {}),
    });
    if (commit("Add an Observation", new Changeset(graph).addObservation(interactionId, obs), String(obs.id))) onClose();
  };
  return (
    <Dialog drawer title={`Add Observation · ${interaction.name}`} onClose={onClose} footer={<Buttons onClose={onClose} ok={["Add", create]} disabled={!stateRef || (!!status && !/^[1-5]\d\d$/.test(status))} />}>
      <dl className="fields form">
        <Row label="State">
          <SelectField label="State" value={stateRef} options={graph.states.map((s) => ({ value: s.id, label: `${s.name}${tested.has(s.id) ? " (has one)" : ""}` }))} onChange={setStateRef} />
        </Row>
        <Row label="Disposition">
          <SelectField label="Disposition" value={disposition} empty="not set" options={DISPOSITIONS} onChange={setDisposition} />
        </Row>
        <Row label="Status">
          <input aria-label="Response status" className="mono narrow" inputMode="numeric" placeholder="200" value={status} onChange={(e) => setStatus(e.target.value.trim())} />
        </Row>
      </dl>
      <p className="muted">Inputs, the response signature and evidence are edited in the expanded view (e).</p>
    </Dialog>
  );
}

export function openAddParameter(interactionId: string): void {
  openDialog((close) => <AddParameter interactionId={interactionId} onClose={close} />);
}

function AddParameter({ interactionId, onClose }: { interactionId: string; onClose(): void }) {
  const graph = useExplorer((s) => s.app?.graph)!;
  const interaction = graph.get(interactionId) as Interaction;
  const [name, setName] = useState("");
  const [location, setLocation] = useState("query");
  const [presence, setPresence] = useState<string | undefined>("optional");
  const [kind, setKind] = useState("string");
  const existing = new Set((((interaction.representation as unknown as Doc).parameters as Doc[] | undefined) ?? []).map((p) => `${String(p.in)}:${String(p.name)}`));
  const clash = existing.has(`${location}:${name.trim()}`);
  const create = () => {
    const n = name.trim();
    const param: Doc = { name: n, in: location, ...(presence ? { presence } : {}), ...(location === "body" ? { bodyPath: `/${n}` } : {}), shape: { kind } };
    const set = new Changeset(graph).update(interactionId, (doc) => {
      const rep = doc.representation as Doc;
      rep.parameters = [...((rep.parameters as Doc[] | undefined) ?? []), param];
    });
    if (commit(`Add parameter ${n}`, set)) {
      notify(`Added ${location} parameter ${n}`);
      onClose();
    }
  };
  return (
    <Dialog drawer title={`Add parameter · ${interaction.name}`} onClose={onClose} footer={<Buttons onClose={onClose} ok={["Add", create]} disabled={!name.trim() || clash} />}>
      <dl className="fields form">
        <Row label="Name" errors={clash ? [{ path: "", message: "This parameter already exists.", keyword: "", schemaPath: "" }] : []}>
          <input aria-label="Parameter name" className="mono" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </Row>
        <Row label="Location">
          <OpenSelectField label="Location" value={location} options={["path", "query", "header", "cookie", "body"]} placeholder="x-trailer" onChange={setLocation} />
        </Row>
        <Row label="Presence">
          <SelectField label="Presence" value={presence} empty="not set" options={["required", "optional", "nullable", "empty-allowed", "valueless"]} onChange={setPresence} />
        </Row>
        <Row label="Shape">
          <SelectField label="Shape kind" value={kind} options={SHAPE_KINDS} onChange={(v) => setKind(v ?? "string")} />
        </Row>
      </dl>
      {location === "path" && !String((interaction.representation as unknown as Doc).path ?? "").includes(`{${name.trim()}}`) && name.trim() && (
        <p className="v-mapped">The path has no {`{${name.trim()}}`} token yet; add it to the path in the expanded view.</p>
      )}
    </Dialog>
  );
}
