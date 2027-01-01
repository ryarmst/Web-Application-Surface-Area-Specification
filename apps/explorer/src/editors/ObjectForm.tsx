import { hasSelector, isOutbound, parametersOf, protocolInfo, typeOfId, type Criterion, type Graph, type Interaction, type ObjectType, type SchemaError, type ScopeRule } from "@wasms/core";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ObjectLink } from "../components/objects";
import { objectOf } from "../model/describe";
import { DISPOSITIONS, EFFECTS, FINDING_TARGETS, groupsOf, METHODS, NAVIGABLE, PRESENCE, SAFETY, evidenceRefs } from "../model/vocab";
import { FINDING_STATUS, manualProvenance, newObservation, setFindingKind, type Doc } from "../model/edit";
import { useExplorer, useScope } from "../store/explorer";
import { openRecordTechnology } from "../dialogs/lazy";
import { CriterionEditor } from "./CriterionEditor";
import { RefListPicker, RefPicker } from "./RefPicker";
import { InlineShape, ShapeEditor } from "./ShapeEditor";
import { completeRule, patchOf, whoOf } from "./patch";
import { CheckField, OpenSelectField, ProtocolField, Row, SelectField, TagsField, TextField, useEdit, useSchemaErrors } from "./fields";
import { DEFAULT_SOURCES, JsonText, ProvenanceEditor, ValueSourceEditor, VocabCombobox, sourceKind } from "./values";

const IN = ["path", "query", "header", "cookie", "body"];
const INPUT_LOCATIONS = ["path", "query", "header", "cookie", "body", "variable"];


function Section({ title, children, open: initial = true, actions }: { title: string; children: ReactNode; open?: boolean; actions?: ReactNode }) {
  const [open, setOpen] = useState(initial);
  return (
    <section className="form-section">
      <h3>
        <button className="link" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {title}
        </button>
        {actions}
      </h3>
      {open && children}
    </section>
  );
}

/** A list editor: one row per item with remove and reorder, plus an add button. */
function ListEditor<T>({ items, onChange, render, add, addLabel, reorder = false, addDisabled }: { items: T[]; onChange(items: T[]): void; render(item: T, i: number, update: (next: T) => void): ReactNode; add(): T; addLabel: string; reorder?: boolean; addDisabled?: string }) {
  return (
    <ul className="list-editor">
      {items.map((item, i) => (
        <li key={i}>
          <div className="list-body">{render(item, i, (next) => onChange(items.map((x, j) => (j === i ? next : x))))}</div>
          <div className="list-tools">
            {reorder && (
              <>
                <button className="icon-btn tiny" aria-label="Move up" disabled={i === 0} onClick={() => onChange(move(items, i, i - 1))}>
                  <ArrowUp size={11} />
                </button>
                <button className="icon-btn tiny" aria-label="Move down" disabled={i === items.length - 1} onClick={() => onChange(move(items, i, i + 1))}>
                  <ArrowDown size={11} />
                </button>
              </>
            )}
            <button className="icon-btn tiny" aria-label={`Remove item ${i + 1}`} onClick={() => onChange(items.filter((_, j) => j !== i))}>
              <Trash2 size={11} />
            </button>
          </div>
        </li>
      ))}
      <li>
        <button className="btn small" disabled={!!addDisabled} title={addDisabled} onClick={() => onChange([...items, add()])}>
          <Plus size={12} /> {addLabel}
        </button>
      </li>
    </ul>
  );
}

const move = <T,>(items: T[], from: number, to: number) => {
  const next = [...items];
  const [x] = next.splice(from, 1);
  next.splice(to, 0, x!);
  return next;
};

/**
 * The expanded editor's form (plan 4.4, 6.1): curated, purpose-built fields per
 * object type. Each field applies as one undoable edit; anything not covered
 * here is edited in the JSON tab.
 */
export function ObjectForm({ id }: { id: string }) {
  const graph = useExplorer((s) => s.app?.graph);
  const errorsAt = useSchemaErrors(id);
  const edit = useEdit();
  if (!graph) return null;
  const obj = objectOf(graph, id) as Doc | undefined;
  const type = typeOfId(id);
  if (!obj || !type) return null;
  const set = (path: Array<string | number>, value: unknown, label?: string) => edit(label ?? `Edit ${path.join(".")}`, (s) => s.set(id, path, value));
  const str = (k: string) => obj[k] as string | undefined;

  return (
    <div className="object-form">
      <Section title="General">
        <dl className="fields form">
          <Row label="Name" errors={errorsAt("/name")}>
            <TextField label="Name" value={str("name")} onCommit={(v) => set(["name"], v.trim(), "Rename")} />
          </Row>
          <Row label="Description" errors={errorsAt("/description")}>
            <TextField label="Description" multiline value={str("description")} onCommit={(v) => set(["description"], v, "Edit description")} />
          </Row>
          {type !== "observation" && (
            <Row label="Tags">
              <TagsField label="Tags" value={(obj.tags as string[] | undefined) ?? []} onChange={(t) => set(["tags"], t, "Edit tags")} />
            </Row>
          )}
          {NAVIGABLE.has(type) && (
            <>
              <Row label="Group">
                <TextField label="Group" value={str("group")} options={groupsOf(graph)} onCommit={(v) => set(["group"], v.trim(), "Set group")} />
              </Row>
            </>
          )}
          {(type !== "observation" || !!obj.provenance) && (
            <Row label="Provenance" errors={errorsAt("/provenance")}>
              <ProvenanceEditor value={obj.provenance as Doc | undefined} onChange={(p) => set(["provenance"], p, "Edit provenance")} />
            </Row>
          )}
        </dl>
      </Section>
      {type === "interaction" && <InteractionForm id={id} obj={obj} set={set} errorsAt={errorsAt} />}
      {type === "observation" && <ObservationForm id={id} obj={obj} set={set} errorsAt={errorsAt} />}
      {type === "state" && <StateForm obj={obj} set={set} />}
      {type === "principal" && (
        <Section title="Principal">
          <dl className="fields form">
            <Row label="Username">
              <TextField label="Username" value={str("username")} onCommit={(v) => set(["username"], v.trim())} />
            </Row>
            <Row label="Roles">
              <RefListPicker label="Roles" types={["role"]} value={(obj.roleRefs as string[] | undefined) ?? []} onChange={(v) => set(["roleRefs"], v, "Edit roles")} />
            </Row>
            <Row label="Credential type">
              <VocabCombobox label="Credential type" registry="credential-types" value={(obj.credential as Doc | undefined)?.type as string | undefined} onCommit={(v) => set(["credential", "type"], v)} />
            </Row>
            <Row label="Secret handle" hint="A name the test engine resolves; the secret itself never enters the model.">
              <TextField label="Secret handle" mono value={(obj.credential as Doc | undefined)?.secretRef as string | undefined} onCommit={(v) => set(["credential", "secretRef"], v.trim())} />
            </Row>
          </dl>
        </Section>
      )}
      {type === "authScheme" && <AuthSchemeForm obj={obj} set={set} errorsAt={errorsAt} />}
      {type === "interface" && <InterfaceForm obj={obj} set={set} errorsAt={errorsAt} />}
      {type === "targetScope" && (
        <Section title="Target Scope">
          <dl className="fields form">
            <Row label="Base URL" errors={errorsAt("/baseUrl")}>
              <TextField label="Base URL" mono value={str("baseUrl")} onCommit={(v) => set(["baseUrl"], v.trim())} />
            </Row>
            <Row label="URL pattern" errors={errorsAt("/urlRegex")} hint="Regular expression matched against full request URLs.">
              <TextField label="URL pattern" mono value={str("urlRegex")} onCommit={(v) => set(["urlRegex"], v.trim())} />
            </Row>
          </dl>
        </Section>
      )}
      {type === "control" && <ControlForm id={id} obj={obj} set={set} errorsAt={errorsAt} />}
      {type === "technology" && <TechnologyForm obj={obj} set={set} errorsAt={errorsAt} />}
      {type === "finding" && <FindingForm id={id} obj={obj} set={set} errorsAt={errorsAt} />}
      {type === "engagement" && <EngagementForm obj={obj} set={set} errorsAt={errorsAt} />}
      {type === "workflow" && <WorkflowForm obj={obj} set={set} errorsAt={errorsAt} />}
      {type === "context" && (
        <Section title="Context">
          <dl className="fields form">
            <Row label="Dimension" errors={errorsAt("/dimension")}>
              <VocabCombobox label="Dimension" registry="context-dimensions" value={str("dimension")} onCommit={(v) => set(["dimension"], v)} />
            </Row>
            <Row label="Value" errors={errorsAt("/value")}>
              <TextField label="Value" value={str("value")} onCommit={(v) => set(["value"], v)} />
            </Row>
          </dl>
        </Section>
      )}
      {type === "shape" && <StandaloneShape obj={obj} id={id} />}
      {type === "entity" && (
        <Section title="Entity">
          <dl className="fields form">
            <Row label="Fields" errors={errorsAt("/fields")}>
              <JsonText label="Fields" multiline value={obj.fields} onCommit={(v) => set(["fields"], v)} />
            </Row>
            <Row label="Relationships" errors={errorsAt("/relationships")}>
              <JsonText label="Relationships" multiline value={obj.relationships} onCommit={(v) => set(["relationships"], v)} />
            </Row>
          </dl>
        </Section>
      )}
    </div>
  );
}

type FormProps = { obj: Doc; set(path: Array<string | number>, value: unknown, label?: string): void; errorsAt?: (path: string) => import("@wasms/core").SchemaError[] };


function InteractionForm({ id, obj, set, errorsAt }: FormProps & { id: string }) {
  const rep = (obj.representation as Doc | undefined) ?? {};
  const http = obj.protocol === "rest" || obj.protocol === "document";
  const params = (rep.parameters as Doc[] | undefined) ?? [];
  const observations = (obj.observations as Doc[] | undefined) ?? [];
  const graph = useExplorer((s) => s.app?.graph)!;
  const operation = (obj.operation as Doc | undefined) ?? {};
  const outbound = obj.direction === "outbound";
  const triggeredBy = (obj.triggeredBy as string[] | undefined) ?? [];
  // Only a request to the application can cause one that the application sends (WASMS-L023).
  const notCauses = [id, ...graph.interactions.filter(isOutbound).map((i) => i.id)];
  return (
    <>
      <Section title="Request">
        <dl className="fields form">
          <Row label="Interface" errors={errorsAt?.("/interfaceRef")}>
            <RefPicker label="Interface" types={["interface"]} required value={obj.interfaceRef as string} onChange={(v) => v && set(["interfaceRef"], v, "Move to Interface")} />
          </Row>
          <Row label="Protocol">
            <span className="mono">{String(obj.protocol)}</span>
          </Row>
          {http ? (
            <>
              <Row label="Method" errors={errorsAt?.("/representation/method")}>
                <TextField label="Method" mono value={rep.method as string | undefined} options={METHODS} onCommit={(v) => set(["representation", "method"], v.trim().toUpperCase())} />
              </Row>
              <Row label="Path" errors={errorsAt?.("/representation/path")} hint="Use {name} for path parameters.">
                <TextField label="Path" mono value={rep.path as string | undefined} onCommit={(v) => set(["representation", "path"], v.trim())} />
              </Row>
              <Row label="Request type">
                <TextField label="Request content type" mono value={rep.requestContentType as string | undefined} options={["application/json", "application/x-www-form-urlencoded", "multipart/form-data", "text/xml"]} onCommit={(v) => set(["representation", "requestContentType"], v.trim())} />
              </Row>
              <Row label="Told apart by" errors={errorsAt?.("/representation/discriminator")} hint="Where one method and path do several things: in, nameOrPath and value, e.g. _method=delete.">
                <JsonText label="Discriminator" value={rep.discriminator} onCommit={(v) => set(["representation", "discriminator"], v)} />
              </Row>
            </>
          ) : (
            <Row label="Representation" errors={errorsAt?.("/representation")}>
              <JsonText label="Representation" multiline value={obj.representation} onCommit={(v) => v && set(["representation"], v)} />
            </Row>
          )}
          <Row label="Direction" errors={errorsAt?.("/direction")} hint={outbound ? "The application sends this request. No tool sends it." : undefined}>
            <SelectField label="Direction" value={(obj.direction as string | undefined) ?? "inbound"} options={["inbound", "outbound"]} onChange={(v) => set(["direction"], v === "outbound" ? v : undefined, "Set direction")} />
          </Row>
          {(outbound || triggeredBy.length > 0) && (
            <Row label="Triggered by" errors={errorsAt?.("/triggeredBy")} hint="The inbound Interactions that cause it.">
              <RefListPicker label="Triggered by" types={["interaction"]} exclude={notCauses} value={triggeredBy} onChange={(v) => set(["triggeredBy"], v, "Edit what triggers it")} />
            </Row>
          )}
          <Row label="Safety">
            <SelectField label="Safety" value={obj.safety as string | undefined} empty="not set" options={SAFETY} onChange={(v) => set(["safety"], v, "Set safety")} />
          </Row>
          <Row label="Fuzzing">
            <CheckField label="Do not fuzz" checked={obj.doNotFuzz === true} onChange={(v) => set(["doNotFuzz"], v || undefined, v ? "Exclude from fuzzing" : "Allow fuzzing")} />
          </Row>
        </dl>
      </Section>
      <Section title="Operation">
        <dl className="fields form">
          <Row label="Action" errors={errorsAt?.("/operation")} hint="What it does, as you state it. Observations record what happened.">
            <SelectField label="Action" value={operation.action as string | undefined} empty="not set" options={EFFECTS} onChange={(v) => (v ? set(["operation", "action"], v, "Set action") : set(["operation"], undefined, "Remove operation"))} />
          </Row>
          {!!operation.action && (
            <>
              <Row label="Entity">
                <RefPicker label="Operation Entity" types={["entity"]} value={operation.entityRef as string | undefined} onChange={(v) => set(["operation", "entityRef"], v, "Set operation Entity")} />
              </Row>
              <Row label="Scope">
                <SelectField label="Scope" value={operation.scope as string | undefined} empty="not set" options={["instance", "collection"]} onChange={(v) => set(["operation", "scope"], v, "Set operation scope")} />
              </Row>
            </>
          )}
        </dl>
      </Section>
      <Section title={`Intended access (${((obj.intendedAccess as Doc[] | undefined) ?? []).length})`}>
        <IntendedAccessRules rules={(obj.intendedAccess as Doc[] | undefined) ?? []} errors={errorsAt?.("/intendedAccess") ?? []} onChange={(next) => set(["intendedAccess"], next, "Edit intended access")} />
      </Section>
      {http && (
        <Section title={`Parameters (${params.length})`}>
          <ParameterList id={id} params={params} errorsAt={errorsAt} onChange={(next) => set(["representation", "parameters"], next, "Edit parameters")} />
        </Section>
      )}
      <Section title={`Observations (${observations.length})`}>
        <ListEditor
          items={observations}
          addLabel="Observation"
          add={() => newObservation({ stateRef: graph.states[0]!.id })}
          addDisabled={graph.states.length ? undefined : "An Observation is made as a State. Create a State first."}
          onChange={(next) => set(["observations"], next, "Edit Observations")}
          render={(o) => <ObservationSummary graph={graph} obs={o} />}
        />
      </Section>
    </>
  );
}

const WHO = [
  { value: "role", label: "Role" },
  { value: "anyone", label: "Anyone" },
  { value: "authenticated", label: "Signed in" },
];

/** Who wrote a rule, when it says so: "Written by: inferred · llm · unverified". A change to the rule makes it the person's, and anything else is edited as JSON. */
const ruleProvenance = (p: Doc) => `Written by: ${[p.origin, p.source, p.verified === true ? "verified" : "unverified"].filter(Boolean).join(" · ")}`;

/** Who should be able to use an Interaction (ADR 0034). A rule that names no Role yet stays here, out of the model. */
function IntendedAccessRules({ rules, onChange, errors }: { rules: Doc[]; onChange(next: Doc[]): void; errors: SchemaError[] }) {
  const list = useDrafts(rules, completeRule, onChange);
  return (
    <>
      <p className="muted">What each Role should get. The matrix marks an Observation that says otherwise. A State that no rule covers has no stated intention.</p>
      <ListEditor
        items={list.items}
        addLabel="Rule"
        add={(): Doc => ({ who: { anyone: true }, access: "denied", provenance: manualProvenance() })}
        onChange={list.change}
        render={(rule, i, update) => {
          const who = whoOf(rule);
          // Who changes what a rule says has written it. A note only explains it.
          const say = (next: Doc) => update({ ...next, provenance: manualProvenance() });
          const n = `Rule ${i + 1}`;
          return (
            <div className="access-rule">
              <div className="shape-line">
                <SelectField label={`${n} who`} value={who.kind} options={WHO} onChange={(v) => v && v !== who.kind && say({ ...rule, who: v === "role" ? {} : { [v]: true } })} />
                {who.kind === "role" && <RefPicker label={`${n} Role`} types={["role"]} required value={who.roleRef} onChange={(v) => v && say({ ...rule, who: { roleRef: v } })} />}
                <SelectField label={`${n} access`} value={rule.access as string | undefined} options={["allowed", "denied"]} onChange={(v) => v && say(patchOf(rule, "access", v))} />
                {(rule.access === "allowed" || rule.objects !== undefined) && (
                  <SelectField
                    label={`${n} objects`}
                    value={rule.objects as string | undefined}
                    empty="objects: any (default)"
                    options={[
                      { value: "own", label: "own objects only" },
                      { value: "any", label: "any object" },
                    ]}
                    onChange={(v) => say(patchOf(rule, "objects", v))}
                  />
                )}
                <SelectField
                  label={`${n} basis`}
                  value={rule.basis as string | undefined}
                  empty="basis: assumed (default)"
                  options={[
                    { value: "stated", label: "stated by the owner" },
                    { value: "assumed", label: "assumed" },
                  ]}
                  onChange={(v) => say(patchOf(rule, "basis", v))}
                />
              </div>
              <TextField label={`${n} note`} placeholder="Note, e.g. where it is stated" value={rule.note as string | undefined} onCommit={(v) => update(patchOf(rule, "note", v.trim()))} />
              {!!rule.provenance && <small className="muted">{ruleProvenance(rule.provenance as Doc)}</small>}
              {!completeRule(rule) && <span className="muted">Not saved until it names a Role.</span>}
            </div>
          );
        }}
      />
      {errors.length > 0 && <span className="field-error">{errors.map((e) => `${e.path}: ${e.message}`).join("; ")}</span>}
    </>
  );
}

function ObservationSummary({ graph, obs }: { graph: Graph; obs: Doc }) {
  return (
    <span className="observation-summary">
      <ObjectLink graph={graph} id={String(obs.id)} /> <span className="muted">as</span> <ObjectLink graph={graph} id={String(obs.stateRef)} />{" "}
      <span className="mono muted">{[obs.disposition, (obs.response as Doc | undefined)?.status].filter(Boolean).join(" · ")}</span>
    </span>
  );
}

export function ParameterList({ id, params, onChange, errorsAt }: { id: string; params: Doc[]; onChange(next: Doc[]): void; errorsAt?: (path: string) => import("@wasms/core").SchemaError[] }) {
  return (
    <ListEditor
      items={params}
      addLabel="Parameter"
      add={() => ({ name: `param${params.length + 1}`, in: "query", shape: { kind: "string" } })}
      onChange={onChange}
      render={(p, i, update) => (
        <div className="parameter">
          <div className="shape-line">
            <TextField label={`Parameter ${i + 1} name`} mono value={String(p.name ?? "")} onCommit={(v) => update(patchOf(p, "name", v.trim()))} />
            <OpenSelectField label={`Parameter ${i + 1} location`} value={String(p.in ?? "query")} options={IN} placeholder="x-trailer" onChange={(v) => update(patchOf(p, "in", v))} />
            <SelectField label={`Parameter ${i + 1} presence`} value={p.presence as string | undefined} empty="presence" options={PRESENCE} onChange={(v) => update(patchOf(p, "presence", v))} />
            {p.in === "body" && <TextField label={`Parameter ${i + 1} body path`} mono placeholder="/json/pointer" value={p.bodyPath as string | undefined} onCommit={(v) => update(patchOf(p, "bodyPath", v.trim()))} />}
          </div>
          <ShapeEditor holder={p} name={String(p.name ?? "value")} objectId={id} path={["representation", "parameters", i]} onChange={update} />
          <span className="inline">
            <span className="muted">Entity</span> <RefPicker label={`Parameter ${i + 1} entity`} types={["entity"]} value={p.entityRef as string | undefined} onChange={(v) => update(patchOf(p, "entityRef", v))} />
          </span>
          <div className="parameter-default">
            <span className="muted" title="A value that makes a normal, working request. Used when no Observation gives one.">Default</span>
            <ValueSourceEditor
              label={`Parameter ${i + 1} default`}
              holder={(p.default as Doc | undefined) ?? {}}
              kinds={DEFAULT_SOURCES}
              empty="no default"
              onChange={(next) => update(patchOf(p, "default", Object.keys(next).length ? next : undefined))}
            />
          </div>
          {errorsAt && errorsAt(`/representation/parameters/${i}`).length > 0 && <span className="field-error">{errorsAt(`/representation/parameters/${i}`).map((e) => e.message).join("; ")}</span>}
        </div>
      )}
    />
  );
}

function ObservationForm({ id, obj, set, errorsAt }: FormProps & { id: string }) {
  const graph = useExplorer((s) => s.app?.graph)!;
  const interaction = graph.observation(id)?.interaction;
  const paramNames = (((interaction?.representation as unknown as Doc)?.parameters as Doc[] | undefined) ?? []).map((p) => String(p.name));
  const inputs = (obj.inputs as Doc[] | undefined) ?? [];
  const response = (obj.response as Doc | undefined) ?? {};
  return (
    <>
      <Section title="Observation">
        <dl className="fields form">
          <Row label="State" errors={errorsAt?.("/stateRef")}>
            <RefPicker label="State" types={["state"]} required value={obj.stateRef as string} onChange={(v) => v && set(["stateRef"], v, "Change State")} />
          </Row>
          <Row label="Disposition" errors={errorsAt?.("/disposition")}>
            <SelectField label="Disposition" value={obj.disposition as string | undefined} empty="not set" options={DISPOSITIONS} onChange={(v) => set(["disposition"], v, "Set disposition")} />
          </Row>
          <Row label="Contexts">
            <RefListPicker label="Contexts" types={["context"]} value={(obj.contextRefs as string[] | undefined) ?? []} onChange={(v) => set(["contextRefs"], v)} />
          </Row>
          <Row label="Control">
            <RefPicker label="Responsible Control" types={["control"]} value={obj.controlRef as string | undefined} onChange={(v) => set(["controlRef"], v)} />
          </Row>
          <Row label="Status" errors={errorsAt?.("/response/status")}>
            <TextField label="Response status" type="number" className="narrow" value={response.status as number | undefined} onCommit={(v) => set(["response", "status"], v ? Number(v) : undefined)} />
          </Row>
        </dl>
      </Section>
      <Section title={`Inputs (${inputs.length})`}>
        <ListEditor
          items={inputs}
          addLabel="Input"
          add={() => (paramNames[0] ? { parameter: paramNames[0], literal: "" } : { name: "value", location: "query", literal: "" })}
          onChange={(next) => set(["inputs"], next, "Edit Inputs")}
          render={(input, i, update) => (
            <div className="input-row">
              <div className="shape-line">
                {"parameter" in input || !("location" in input) ? (
                  <TextField label={`Input ${i + 1} parameter`} mono value={String(input.parameter ?? "")} options={paramNames} onCommit={(v) => update(patchOf(input, "parameter", v.trim()))} />
                ) : (
                  <>
                    <TextField label={`Input ${i + 1} name`} mono value={String(input.name ?? "")} onCommit={(v) => update(patchOf(input, "name", v.trim()))} />
                    <SelectField label={`Input ${i + 1} location`} value={String(input.location ?? "query")} options={INPUT_LOCATIONS} onChange={(v) => update(patchOf(input, "location", v))} />
                  </>
                )}
              </div>
              <ValueSourceEditor holder={input} onChange={update} />
              {!sourceKind(input) && <span className="field-error">Choose where the value comes from.</span>}
            </div>
          )}
        />
      </Section>
      <Section title="Response signature">
        <CriterionEditor label="Response signature" value={(response.signature as Criterion[] | undefined) ?? []} evidence={evidenceRefs(obj)} onChange={(next) => set(["response", "signature"], next, "Edit response signature")} />
      </Section>
    </>
  );
}

function StateForm({ obj, set }: FormProps) {
  const session = (obj.session as Doc | undefined) ?? {};
  return (
    <Section title="State">
      <dl className="fields form">
        <Row label="Principal">
          <RefPicker label="Principal" types={["principal"]} value={obj.principalRef as string | undefined} onChange={(v) => set(["principalRef"], v)} />
        </Row>
        <Row label="Roles">
          <RefListPicker label="Roles" types={["role"]} value={(obj.roleRefs as string[] | undefined) ?? []} onChange={(v) => set(["roleRefs"], v, "Edit roles")} />
        </Row>
        <Row label="Auth Scheme">
          <RefPicker label="Auth Scheme" types={["authScheme"]} value={obj.authSchemeRef as string | undefined} onChange={(v) => set(["authSchemeRef"], v)} />
        </Row>
        <Row label="Established by">
          <RefPicker label="Establishing Workflow" types={["workflow"]} value={(obj.establishedBy as Doc | undefined)?.workflowRef as string | undefined} onChange={(v) => set(["establishedBy", "workflowRef"], v)} />
        </Row>
        <Row label="Expires after">
          <TextField label="Session lifetime in seconds" type="number" className="narrow" value={session.expiresAfterSeconds as number | undefined} onCommit={(v) => set(["session", "expiresAfterSeconds"], v ? Number(v) : undefined)} />
        </Row>
        <Row label="Refresh with">
          <RefPicker label="Refresh Workflow" types={["workflow"]} value={session.refreshWorkflowRef as string | undefined} onChange={(v) => set(["session", "refreshWorkflowRef"], v)} />
        </Row>
        <Row label="Re-authenticate on">
          <CriterionEditor label="Re-authenticate on" value={(session.reauthenticateOn as Criterion[] | undefined) ?? []} onChange={(v) => set(["session", "reauthenticateOn"], v)} />
        </Row>
      </dl>
    </Section>
  );
}

function AuthSchemeForm({ obj, set, errorsAt }: FormProps) {
  const check = (obj.sessionCheck as Doc | undefined) ?? {};
  return (
    <Section title="Auth Scheme">
      <dl className="fields form">
        <Row label="Type" errors={errorsAt?.("/type")}>
          <VocabCombobox label="Type" registry="auth-scheme-types" value={obj.type as string | undefined} onCommit={(v) => set(["type"], v)} />
        </Row>
        <Row label="Login Workflow">
          <RefPicker label="Login Workflow" types={["workflow"]} value={obj.loginWorkflowRef as string | undefined} onChange={(v) => set(["loginWorkflowRef"], v)} />
        </Row>
        <Row label="Session check">
          <RefPicker label="Session check Interaction" types={["interaction"]} value={check.interactionRef as string | undefined} onChange={(v) => set(["sessionCheck", "interactionRef"], v)} />
        </Row>
        <Row label="Check passes when">
          <CriterionEditor label="Session check criteria" value={(check.successCriteria as Criterion[] | undefined) ?? []} onChange={(v) => set(["sessionCheck", "successCriteria"], v)} />
        </Row>
        <Row label="Unauthenticated looks like">
          <CriterionEditor label="Unauthenticated signature" value={(obj.unauthenticatedSignature as Criterion[] | undefined) ?? []} onChange={(v) => set(["unauthenticatedSignature"], v)} />
        </Row>
        <Row label="Session identifiers" errors={errorsAt?.("/sessionIdentifiers")}>
          <JsonText label="Session identifiers" multiline value={obj.sessionIdentifiers} onCommit={(v) => set(["sessionIdentifiers"], v)} />
        </Row>
        <Row label="Companion tokens" errors={errorsAt?.("/companionTokens")}>
          <JsonText label="Companion tokens" multiline value={obj.companionTokens} onCommit={(v) => set(["companionTokens"], v)} />
        </Row>
        <Row label="CSRF" errors={errorsAt?.("/csrf")}>
          <JsonText label="CSRF" multiline value={obj.csrf} onCommit={(v) => set(["csrf"], v)} />
        </Row>
      </dl>
    </Section>
  );
}

function InterfaceForm({ obj, set, errorsAt }: FormProps) {
  const defaults = (obj.defaultSignatures as Record<string, Criterion[]> | undefined) ?? {};
  const [adding, setAdding] = useState<string>();
  const unused = DISPOSITIONS.filter((d) => !(d in defaults));
  // Offered where the protocol's registry entry lists more than one; a value already there is always shown.
  const info = protocolInfo(String(obj.protocol));
  const transports: readonly string[] = info?.transports ?? [];
  return (
    <>
      <Section title="Interface">
        <dl className="fields form">
          <Row label="Target Scope" errors={errorsAt?.("/targetScopeRef")}>
            <RefPicker label="Target Scope" types={["targetScope"]} required value={obj.targetScopeRef as string} onChange={(v) => v && set(["targetScopeRef"], v)} />
          </Row>
          <Row label="Protocol" errors={errorsAt?.("/protocol")}>
            <ProtocolField value={obj.protocol as string} onChange={(v) => set(["protocol"], v)} />
          </Row>
          {(transports.length > 1 || obj.transport !== undefined) && (
            <Row label="Transport" errors={errorsAt?.("/transport")} hint="How its messages travel. A GraphQL operation can name its own.">
              <SelectField label="Transport" value={obj.transport as string | undefined} empty={`default${info ? ` (${info.transport})` : ""}`} options={transports} onChange={(v) => set(["transport"], v, "Set transport")} />
            </Row>
          )}
          <Row label="Auth Schemes">
            <RefListPicker label="Auth Schemes" types={["authScheme"]} value={(obj.authSchemeRefs as string[] | undefined) ?? []} onChange={(v) => set(["authSchemeRefs"], v)} />
          </Row>
          <Row label="Applicable States" hint="Empty: every State applies.">
            <RefListPicker label="Applicable States" types={["state"]} value={(obj.applicableStateRefs as string[] | undefined) ?? []} onChange={(v) => set(["applicableStateRefs"], v)} />
          </Row>
        </dl>
      </Section>
      <Section title="Default signatures">
        {Object.entries(defaults).map(([disposition, criteria]) => (
          <div key={disposition} className="default-signature">
            <h4>
              {disposition}
              <button className="icon-btn tiny" aria-label={`Remove the ${disposition} signature`} onClick={() => set(["defaultSignatures", disposition], undefined)}>
                <Trash2 size={11} />
              </button>
            </h4>
            <CriterionEditor label={`${disposition} signature`} value={criteria} onChange={(v) => set(["defaultSignatures", disposition], v)} />
          </div>
        ))}
        <span className="inline">
          <SelectField label="Add a signature for" empty="Add a signature for…" value={adding} options={unused} onChange={setAdding} />
          <button className="btn small" disabled={!adding} onClick={() => {
              if (adding) set(["defaultSignatures", adding], [{ condition: adding === "denied" ? "$statusCode == 403" : adding === "unauthenticated" ? "$statusCode == 401" : "$statusCode == 200" }]);
              setAdding(undefined);
            }}
          >
            <Plus size={12} /> Add
          </button>
        </span>
      </Section>
    </>
  );
}

function ControlForm({ id, obj, set, errorsAt }: FormProps & { id: string }) {
  const applies = (obj.appliesTo as Doc | undefined) ?? {};
  // A new document cannot be added to somebody else's proposal.
  const proposed = !!useScope();
  return (
    <Section title="Control">
      <dl className="fields form">
        <Row label="Type" errors={errorsAt?.("/type")}>
          <VocabCombobox label="Type" registry="control-types" value={obj.type as string | undefined} onCommit={(v) => set(["type"], v)} />
        </Row>
        <Row label="Technology">
          <RefPicker label="Technology" types={["technology"]} value={obj.technologyRef as string | undefined} onChange={(v) => set(["technologyRef"], v)} />
          {!obj.technologyRef && !proposed && (
            <button className="btn small" onClick={() => openRecordTechnology({ control: id })}>
              <Plus size={12} /> New Technology
            </button>
          )}
        </Row>
        <Row label="Target Scopes" errors={errorsAt?.("/appliesTo")}>
          <RefListPicker label="Applies to Target Scopes" types={["targetScope"]} value={(applies.targetScopeRefs as string[] | undefined) ?? []} onChange={(v) => set(["appliesTo", "targetScopeRefs"], v)} />
        </Row>
        <Row label="Interfaces">
          <RefListPicker label="Applies to Interfaces" types={["interface"]} value={(applies.interfaceRefs as string[] | undefined) ?? []} onChange={(v) => set(["appliesTo", "interfaceRefs"], v)} />
        </Row>
        <Row label="Interactions">
          <RefListPicker label="Applies to Interactions" types={["interaction"]} value={(applies.interactionRefs as string[] | undefined) ?? []} onChange={(v) => set(["appliesTo", "interactionRefs"], v)} />
        </Row>
        <Row label="Path pattern">
          <TextField label="Path pattern" mono value={applies.pathPattern as string | undefined} onCommit={(v) => set(["appliesTo", "pathPattern"], v.trim())} />
        </Row>
        <Row label="Blocked looks like">
          <CriterionEditor label="Block signature" value={(obj.blockSignature as Criterion[] | undefined) ?? []} onChange={(v) => set(["blockSignature"], v)} />
        </Row>
      </dl>
    </Section>
  );
}

/** Items a list keeps to itself until they are complete, so an unfinished one never reaches the model. */
function useDrafts(items: Doc[], complete: (item: Doc) => boolean, onChange: (next: Doc[]) => void) {
  const [drafts, setDrafts] = useState<Doc[]>([]);
  const change = (next: Doc[]) => {
    const done = next.filter(complete);
    setDrafts(next.filter((x) => !complete(x)));
    if (JSON.stringify(done) !== JSON.stringify(items)) onChange(done);
  };
  return { items: [...items, ...drafts], change };
}

const SEEN_AT: ObjectType[] = ["interaction", "observation", "interface", "targetScope"];

function TechnologyForm({ obj, set, errorsAt }: FormProps) {
  const graph = useExplorer((s) => s.app?.graph)!;
  const stored = useExplorer((s) => s.app?.evidence ?? []);
  const applies = (obj.appliesTo as Doc | undefined) ?? {};
  const setApplies = (key: string, value: unknown) => {
    const next = patchOf(applies, key, value);
    set(["appliesTo"], Object.keys(next).length ? next : undefined, "Edit where it applies");
  };
  const refs = (key: string) => (applies[key] as string[] | undefined) ?? [];
  const indicators = useDrafts((obj.indicators as Doc[] | undefined) ?? [], (i) => !!i.description, (v) => set(["indicators"], v, "Edit what gave it away"));
  const parameters = useDrafts((applies.parameters as Doc[] | undefined) ?? [], (p) => !!p.interactionRef && !!p.parameter, (v) => setApplies("parameters", v));
  return (
    <>
      <Section title="Technology">
        <dl className="fields form">
          <Row label="Product" errors={errorsAt?.("/product")}>
            <VocabCombobox label="Product" registry="technologies" value={obj.product as string | undefined} onCommit={(v) => v && set(["product"], v)} />
          </Row>
          <Row label="Version">
            <TextField label="Version" mono value={obj.version as string | undefined} onCommit={(v) => set(["version"], v.trim())} />
          </Row>
          <Row label="Category" errors={errorsAt?.("/category")}>
            <VocabCombobox label="Category" registry="technology-categories" value={obj.category as string | undefined} onCommit={(v) => set(["category"], v)} />
          </Row>
        </dl>
      </Section>
      <Section title="What gave it away">
        <ListEditor
          items={indicators.items}
          addLabel="Indicator"
          add={(): Doc => ({})}
          onChange={indicators.change}
          render={(item, i, update) => {
            const evidence = (item.evidence as string[] | undefined) ?? [];
            return (
              <>
                <dl className="fields form">
                  <Row label="What was seen">
                    <TextField label={`Indicator ${i + 1}`} multiline placeholder="e.g. A stack trace names com.fasterxml.jackson.core" value={item.description as string | undefined} onCommit={(v) => update(patchOf(item, "description", v.trim()))} />
                  </Row>
                  <Row label="Seen at">
                    <RefPicker label={`Indicator ${i + 1} seen at`} types={SEEN_AT} value={item.seenAtRef as string | undefined} onChange={(v) => update(patchOf(item, "seenAtRef", v))} />
                  </Row>
                  <Row label="Evidence">
                    <div className="evidence-checks">
                      {[...new Set([...evidence, ...stored])].map((h) => (
                        <CheckField key={h} label={`${h.slice(7, 19)}…`} checked={evidence.includes(h)} onChange={(on) => update(patchOf(item, "evidence", on ? [...evidence, h] : evidence.filter((x) => x !== h)))} />
                      ))}
                      {!stored.length && !evidence.length && <span className="muted">No exchanges stored.</span>}
                    </div>
                  </Row>
                </dl>
                {!item.description && <span className="muted">Not saved until it says what was seen.</span>}
              </>
            );
          }}
        />
      </Section>
      <Section title="Applies to">
        <p className="muted">Where you believe it is used. Leave this empty while that is not known.</p>
        <dl className="fields form">
          <Row label="Target Scopes">
            <RefListPicker label="Applies to Target Scopes" types={["targetScope"]} value={refs("targetScopeRefs")} onChange={(v) => setApplies("targetScopeRefs", v)} />
          </Row>
          <Row label="Interfaces">
            <RefListPicker label="Applies to Interfaces" types={["interface"]} value={refs("interfaceRefs")} onChange={(v) => setApplies("interfaceRefs", v)} />
          </Row>
          <Row label="Interactions">
            <RefListPicker label="Applies to Interactions" types={["interaction"]} value={refs("interactionRefs")} onChange={(v) => setApplies("interactionRefs", v)} />
          </Row>
          <Row label="Parameters">
            <ListEditor
              items={parameters.items}
              addLabel="Parameter"
              add={(): Doc => ({})}
              onChange={parameters.change}
              render={(item, i, update) => {
                const interaction = item.interactionRef ? (graph.get(String(item.interactionRef)) as Interaction | undefined) : undefined;
                const names = interaction ? [...new Set(parametersOf(interaction).map((p) => p.name))] : [];
                return (
                  <span className="inline">
                    <RefPicker label={`Parameter ${i + 1} Interaction`} types={["interaction"]} value={item.interactionRef as string | undefined} onChange={(v) => update(v ? { interactionRef: v } : {})} />
                    {interaction && (names.length ? <SelectField label={`Parameter ${i + 1}`} empty="Choose…" value={item.parameter as string | undefined} options={names} onChange={(v) => update(patchOf(item, "parameter", v))} /> : <span className="muted">It has no parameters.</span>)}
                  </span>
                );
              }}
            />
          </Row>
        </dl>
      </Section>
    </>
  );
}

const SELECTORS = [
  { key: "groups", label: "Groups" },
  { key: "targetScopeRefs", label: "Target Scopes" },
  { key: "interfaceRefs", label: "Interfaces" },
  { key: "interactionRefs", label: "Interactions" },
  { key: "urlPattern", label: "URL pattern" },
] as const;
const REF_TYPES = { targetScopeRefs: "targetScope", interfaceRefs: "interface", interactionRefs: "interaction" } as const;

/** One scope rule: the selectors it uses, and a menu to add another. An Interaction matches when any of them names it. */
function ScopeRuleFields({ rule, update, name, errors }: { rule: Doc; update(next: Doc): void; name(field: string): string; errors?: SchemaError[] }) {
  const graph = useExplorer((s) => s.app?.graph)!;
  const [added, setAdded] = useState<string[]>([]);
  const used = SELECTORS.filter((s) => rule[s.key] !== undefined || added.includes(s.key));
  const unused = SELECTORS.filter((s) => !used.includes(s));
  const put = (key: string) => (v: unknown) => update(patchOf(rule, key, v));
  const list = (key: string) => (rule[key] as string[] | undefined) ?? [];
  return (
    <>
      <dl className="fields form">
        {used.map(({ key, label }) => (
          <Row key={key} label={label} errors={key === "urlPattern" ? errors : undefined}>
            {key === "groups" ? (
              <TagsField label={name("groups")} suggestions={groupsOf(graph)} value={list(key)} onChange={put(key)} />
            ) : key === "urlPattern" ? (
              <TextField label={name("URL pattern")} mono placeholder="/payments/" value={rule.urlPattern as string | undefined} onCommit={(v) => put(key)(v.trim())} />
            ) : (
              <RefListPicker label={name(label)} types={[REF_TYPES[key]]} value={list(key)} onChange={put(key)} />
            )}
          </Row>
        ))}
        {unused.length > 0 && (
          <Row label={used.length ? "Or by" : "Match by"}>
            <select aria-label={name("match by")} value="" onChange={(e) => setAdded([...added, e.target.value])}>
              <option value="">Choose…</option>
              {unused.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </Row>
        )}
        <Row label="Reason">
          <TextField label={name("reason")} value={rule.reason as string | undefined} onCommit={(v) => put("reason")(v.trim())} />
        </Row>
      </dl>
      {!hasSelector(rule as ScopeRule) && <span className="muted">Not saved until it matches something.</span>}
    </>
  );
}

/** One list of scope rules. A rule that selects nothing yet stays here, out of the model. */
function ScopeRules({ label, hint, rules, onChange, errorsAt, at }: { label: string; hint: string; rules: Doc[]; onChange(next: Doc[]): void; errorsAt?: FormProps["errorsAt"]; at: string }) {
  const list = useDrafts(rules, (r) => hasSelector(r as ScopeRule), onChange);
  return (
    <Section title={label}>
      <p className="muted">{hint}</p>
      <ListEditor
        items={list.items}
        addLabel="Rule"
        add={(): Doc => ({})}
        onChange={list.change}
        render={(rule, i, update) => <ScopeRuleFields rule={rule} update={update} name={(field) => `${label} rule ${i + 1} ${field}`} errors={errorsAt?.(`${at}/${i}/urlPattern`)} />}
      />
    </Section>
  );
}

function EngagementForm({ obj, set, errorsAt }: FormProps) {
  const rules = (key: string) => (obj[key] as Doc[] | undefined) ?? [];
  return (
    <>
      <Section title="Engagement">
        <dl className="fields form">
          <Row label="Starts" errors={errorsAt?.("/startsOn")}>
            <TextField label="Starts" type="date" value={obj.startsOn as string | undefined} onCommit={(v) => set(["startsOn"], v)} />
          </Row>
          <Row label="Ends" errors={errorsAt?.("/endsOn")}>
            <TextField label="Ends" type="date" value={obj.endsOn as string | undefined} onCommit={(v) => set(["endsOn"], v)} />
          </Row>
        </dl>
      </Section>
      <ScopeRules label="In scope" hint="With no rules, everything is in scope." rules={rules("inScope")} at="/inScope" errorsAt={errorsAt} onChange={(v) => set(["inScope"], v, "Edit scope")} />
      <ScopeRules label="Out of scope" hint="These win over the rules above." rules={rules("outOfScope")} at="/outOfScope" errorsAt={errorsAt} onChange={(v) => set(["outOfScope"], v, "Edit scope")} />
    </>
  );
}

function FindingForm({ id, obj, set, errorsAt }: FormProps & { id: string }) {
  const kind = (obj.kind === "vulnerability" ? "vulnerability" : "behavior") as "behavior" | "vulnerability";
  const stored = useExplorer((s) => s.app?.evidence ?? []);
  const edit = useEdit();
  const evidence = (obj.evidence as string[] | undefined) ?? [];
  return (
    <Section title="Finding">
      <dl className="fields form">
        <Row label="Kind" errors={errorsAt?.("/kind")}>
          <SelectField label="Kind" value={kind} options={["behavior", "vulnerability"]} onChange={(v) => v && edit(`Make it a ${v}`, (s) => s.update(id, (f) => setFindingKind(f, v as typeof kind)))} />
        </Row>
        <Row label="Status" errors={errorsAt?.("/status")}>
          <SelectField label="Status" value={obj.status as string} options={FINDING_STATUS[kind]} onChange={(v) => v && set(["status"], v, "Change status")} />
        </Row>
        {kind === "vulnerability" && (
          <Row label="Severity" errors={errorsAt?.("/severity")}>
            <SelectField label="Severity" value={obj.severity as string} options={["critical", "high", "medium", "low", "info"]} onChange={(v) => v && set(["severity"], v, "Set severity")} />
          </Row>
        )}
        <Row label="Code">
          <VocabCombobox label="Code" registry="finding-codes" value={obj.code as string | undefined} onCommit={(v) => set(["code"], v)} />
        </Row>
        <Row label="Targets" errors={errorsAt?.("/targetRefs")}>
          <RefListPicker label="Targets" types={FINDING_TARGETS} value={(obj.targetRefs as string[] | undefined) ?? []} onChange={(v) => set(["targetRefs"], v, "Edit targets")} />
        </Row>
        {kind === "behavior" ? (
          <Row label="Behaviour" errors={errorsAt?.("/state")}>
            <TextField label="Behaviour" multiline value={obj.state as string | undefined} onCommit={(v) => set(["state"], v)} />
          </Row>
        ) : (
          <Row label="Remediation">
            <TextField label="Remediation" multiline value={obj.remediation as string | undefined} onCommit={(v) => set(["remediation"], v)} />
          </Row>
        )}
        <Row label="Evidence">
          <div className="evidence-checks">
            {[...new Set([...evidence, ...stored])].map((h) => (
              <CheckField key={h} label={`${h.slice(7, 19)}…`} checked={evidence.includes(h)} onChange={(on) => set(["evidence"], on ? [...evidence, h] : evidence.filter((x) => x !== h))} />
            ))}
            {!stored.length && !evidence.length && <span className="muted">No exchanges stored.</span>}
          </div>
        </Row>
      </dl>
    </Section>
  );
}

function WorkflowForm({ obj, set, errorsAt }: FormProps) {
  const steps = (obj.steps as Doc[] | undefined) ?? [];
  return (
    <>
      <Section title="Workflow">
        <dl className="fields form">
          <Row label="Standard flow">
            <VocabCombobox label="Standard flow" registry="standard-flows" value={obj.standardFlow as string | undefined} onCommit={(v) => set(["standardFlow"], v)} />
          </Row>
          <Row label="Produces States">
            <RefListPicker label="Produces States" types={["state"]} value={(obj.producesStates as string[] | undefined) ?? []} onChange={(v) => set(["producesStates"], v)} />
          </Row>
        </dl>
      </Section>
      <Section title={`Steps (${steps.length})`}>
        {errorsAt && errorsAt("/steps").length > 0 && <p className="field-error">{errorsAt("/steps").map((e) => `${e.path}: ${e.message}`).join("; ")}</p>}
        <ListEditor
          items={steps}
          reorder
          addLabel="Step"
          add={() => ({ stepId: `step${steps.length + 1}`, interactionRef: undefined as unknown as string })}
          onChange={(next) => set(["steps"], next.map((s) => Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined))), "Edit steps")}
          render={(step, i, update) => (
            <div className="workflow-step">
              <div className="shape-line">
                <TextField label={`Step ${i + 1} id`} mono value={String(step.stepId ?? "")} onCommit={(v) => update(patchOf(step, "stepId", v.trim()))} />
                {!!step.computed && <span className="muted">computes {String((step.computed as Doc).fn)}; edit it in Workflows</span>}
                {!step.computed && <RefPicker label={`Step ${i + 1} Interaction`} types={["interaction"]} value={step.interactionRef as string | undefined} onChange={(v) => update(patchOf(patchOf(step, "workflowRef", undefined), "interactionRef", v))} />}
              </div>
              {!step.computed && <><span className="inline">
                <span className="muted">expects</span> <RefPicker label={`Step ${i + 1} Observation`} types={["observation"]} value={step.observationRef as string | undefined} onChange={(v) => update(patchOf(step, "observationRef", v))} />
                <span className="muted">as</span> <RefPicker label={`Step ${i + 1} State`} types={["state"]} value={step.stateRef as string | undefined} onChange={(v) => update(patchOf(step, "stateRef", v))} />
              </span>
              <CriterionEditor label={`Step ${i + 1} success criteria`} value={(step.successCriteria as Criterion[] | undefined) ?? []} onChange={(v) => update(patchOf(step, "successCriteria", v))} /></>}
            </div>
          )}
        />
      </Section>
    </>
  );
}

/** Keys every Shape document keeps when its kind changes. */
const SHAPE_ENVELOPE = ["$schema", "id", "applicationRef", "name", "slug", "description", "semantic", "tracking", "encodings", "examples", "hints", "provenance", "tags", "group", "extensions"];

function StandaloneShape({ obj, id }: { obj: Doc; id: string }) {
  const edit = useEdit();
  const inline = Object.fromEntries(Object.entries(obj).filter(([k]) => !SHAPE_ENVELOPE.includes(k) || k === "description"));
  return (
    <Section title={`Shape · ${String(obj.kind ?? "")}`}>
      <InlineShape
        shape={inline}
        objectId={id}
        path={[]}
        onChange={(next) => {
          edit("Edit Shape", (set) =>
            set.update(id, (doc) => {
              for (const k of Object.keys(doc)) if (!SHAPE_ENVELOPE.includes(k)) delete doc[k];
              Object.assign(doc, next);
            }),
          );
        }}
      />
    </Section>
  );
}
