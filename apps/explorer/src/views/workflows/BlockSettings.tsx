import type { Graph, JsonValue, Workflow } from "@wasms/core";
import { ArrowLeft, ArrowRight, Trash2, X } from "lucide-react";
import { useState } from "react";
import { CheckField, SelectField, TextField } from "../../editors/fields";
import { nameOf } from "../../model/describe";
import { appHref } from "../../routing";
import { COMPUTATIONS, describeArgument, describeFunction, labelOf } from "./computations";
import { needsValue } from "./BlockNode";
import { NextSettings } from "./NextSettings";
import {
  addOutput,
  addWorkflowInput,
  exactSource,
  RESULT,
  setFunction,
  expressionFor,
  removeOutput,
  removeWorkflowInput,
  renameStep,
  responseValues,
  setInput,
  stepAt,
  type Block,
  type BlockId,
  type InputPort,
} from "./model";

export type Edit = (label: string, change: (wf: Workflow) => void) => void;

const STEP_ID = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** A typed value: JSON for numbers, booleans and structures, otherwise the text itself. */
function parseTyped(text: string, port: InputPort): JsonValue {
  const structured = /^(integer|number|boolean|null|json-|array|object)/.test(port.kind ?? "") || (port.binding?.literal !== undefined && typeof port.binding.literal !== "string");
  if (!structured) return text;
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    return text;
  }
}

/** Where one input's value comes from: the same choices as drawing a line, plus a typed value or an expression. */
function InputRow({ port, block, blocks, wf, edit }: { port: InputPort; block: Block; blocks: Block[]; wf: Workflow; edit: Edit }) {
  // An expression is stored once it is written; an empty one would be invalid.
  const [writing, setWriting] = useState(false);
  const isOutput = block.kind === "outputs";
  const b = port.binding;
  const source = exactSource(b?.expression);
  const earlier = blocks.slice(0, blocks.indexOf(block)).filter((x) => x.kind === "step");
  const value = writing ? "expression" : source ? expressionFor(source) : b?.computed ? "computed" : b?.expression !== undefined ? "expression" : b?.literal !== undefined ? "literal" : "";
  const known = value === "" || !source || (source.stepId ? earlier.some((s) => s.title === source.stepId && s.outputs.some((o) => o.name === source.name)) : wf.inputs?.some((i) => i.name === source.name));
  const set = (next: Parameters<typeof setInput>[3]) => edit(`Set ${port.name}`, (w) => setInput(w, block.id, port.name, next));
  const choose = (v: string) => {
    setWriting(v === "expression");
    if (v === "") set(undefined);
    else if (v === "literal") set({ literal: "" });
    else if (v === "new") edit(`Add input ${port.name}`, (w) => setInput(w, block.id, port.name, { expression: expressionFor({ name: addWorkflowInput(w, port.name) }) }));
    else if (v.startsWith("$")) set({ expression: v });
  };
  const what = block.step?.computed ? describeArgument(block.step.computed.fn, port.name) : undefined;
  // A setting with a few choices needs no other source.
  const choices = port.options && (b?.literal === undefined ? !b : port.options.includes(String(b.literal))) ? port.options : undefined;
  return (
    <li className={needsValue(port) ? "warn" : undefined}>
      <span className="port-label">
        <span className="mono" title={what ?? port.name}>
          {port.name}
        </span>
        <small className="muted">{[port.where, port.required && "required"].filter(Boolean).join(", ")}</small>
      </span>
      {choices && (
        <span className="value">
          <SelectField label={`Value of ${port.name}`} empty={`${port.otherwise} (default)`} value={b?.literal as string | undefined} options={choices} onChange={(v) => set(v ? { literal: v } : undefined)} />
        </span>
      )}
      {!choices && <span className="value">
        <select aria-label={`Value of ${port.name}`} value={value} onChange={(e) => choose(e.target.value)}>
          <option value="">{isOutput ? "Remove" : port.fallback ? `From the ${port.fallback}` : port.otherwise ? `${port.otherwise} (default)` : "Not set"}</option>
          {!isOutput && <option value="literal">Typed value</option>}
          {b?.computed && <option value="computed">Computed value</option>}
          {!known && <option value={value}>{value}</option>}
          <optgroup label="Workflow inputs">
            {(wf.inputs ?? []).map((i) => (
              <option key={i.name} value={expressionFor({ name: i.name })}>
                inputs.{i.name}
              </option>
            ))}
            {!isOutput && <option value="new">New input…</option>}
          </optgroup>
          {earlier
            .filter((s) => s.outputs.some((o) => !o.missing))
            .map((s) => (
              <optgroup key={s.id} label={`${s.number} ${s.title}`}>
                {s.outputs
                  .filter((o) => !o.missing)
                  .map((o) => (
                    <option key={o.name} value={expressionFor({ stepId: s.title, name: o.name })}>
                      {s.title}.{o.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          <option value="expression">Expression</option>
        </select>
        {value === "literal" && <TextField label={`Typed value of ${port.name}`} mono value={typeof b?.literal === "string" ? b.literal : JSON.stringify(b?.literal)} onCommit={(v) => set({ literal: parseTyped(v, port) })} />}
        {value === "expression" && (
          <TextField
            label={`Expression for ${port.name}`}
            mono
            placeholder={block.step?.computed ? "$secrets.name or text with {$inputs.name}" : "$session.token"}
            value={writing && source ? "" : b?.expression}
            onCommit={(v) => {
              if (!v.trim()) return;
              setWriting(false);
              set({ expression: v.trim() });
            }}
          />
        )}
      </span>}
    </li>
  );
}

export type SettingsTab = "values" | "next";

/** The settings of the selected block, below the canvas. */
export function BlockSettings({
  graph,
  slug,
  wf,
  block,
  blocks,
  editable,
  edit,
  onMove,
  onRemove,
  onClose,
  tab,
  onTab,
}: {
  graph: Graph;
  slug: string;
  wf: Workflow;
  block: Block;
  blocks: Block[];
  editable: boolean;
  edit: Edit;
  onMove(id: BlockId, by: number): void;
  onRemove(id: BlockId): void;
  onClose(): void;
  tab: SettingsTab;
  onTab(tab: SettingsTab): void;
}) {
  const step = block.step;
  const [problem, setProblem] = useState<string>();
  const siblings = block.teardown ? (wf.teardown ?? []) : wf.steps;
  const at = Number(block.id.split("/")[1]);
  const interaction = graph.interactions.find((i) => i.id === step?.interactionRef);
  const patch = (label: string, key: "observationRef" | "stateRef", v: string | undefined) =>
    edit(label, (w) => {
      const s = stepAt(w, block.id)!;
      if (v) s[key] = v;
      else delete s[key];
    });
  const last = !block.teardown && wf.steps.length === 1;
  const next = !!step && tab === "next";
  return (
    <section className="workflow-settings" aria-label="Block settings">
      <header>
        <h2>
          {step && <span className="step-badge mono">{block.number}</span>} {block.title}
          {step && <span className="muted mono"> {[block.verb, block.target].filter(Boolean).join(" ")}</span>}
        </h2>
        {step && (
          <div className="segmented small" role="radiogroup" aria-label="Step settings">
            {(["values", "next"] as const).map((t) => (
              <button key={t} role="radio" aria-checked={tab === t} className={tab === t ? "on" : ""} onClick={() => onTab(t)}>
                {t === "values" ? "Values" : `What happens next${block.rules.length ? ` (${block.rules.length})` : ""}`}
              </button>
            ))}
          </div>
        )}
        <span className="spacer" />
        {step && editable && (
          <>
            <button className="icon-btn" aria-label="Move earlier" title="Move earlier" disabled={at === 0} onClick={() => onMove(block.id, -1)}>
              <ArrowLeft size={14} />
            </button>
            <button className="icon-btn" aria-label="Move later" title="Move later" disabled={at === siblings.length - 1} onClick={() => onMove(block.id, 1)}>
              <ArrowRight size={14} />
            </button>
            <button className="btn small" disabled={last} title={last ? "A Workflow needs at least one step" : undefined} onClick={() => onRemove(block.id)}>
              <Trash2 size={12} /> Remove step
            </button>
          </>
        )}
        <button className="icon-btn" aria-label="Close settings" title="Close settings" onClick={onClose}>
          <X size={14} />
        </button>
      </header>
      {/* A template's settings can be read but not changed. */}
      <fieldset disabled={!editable} className={`settings-columns${next ? " next" : step ? " step" : ""}`}>
        {next && <NextSettings graph={graph} wf={wf} block={block} edit={edit} />}
        {step && !next && (
          <div>
            <h3>Step</h3>
            <label>
              Name
              <TextField
                label="Step name"
                mono
                value={step.stepId}
                onCommit={(v) => {
                  const name = v.trim();
                  if (!STEP_ID.test(name)) return setProblem("Use letters, digits, - and _, starting with a letter or _.");
                  if ([...wf.steps, ...(wf.teardown ?? [])].some((s) => s !== step && s.stepId === name)) return setProblem(`Another step is named ${name}.`);
                  setProblem(undefined);
                  edit(`Rename ${step.stepId}`, (w) => renameStep(w, block.id, name));
                }}
              />
            </label>
            {problem && (
              <span className="field-error" role="alert">
                {problem}
              </span>
            )}
            {step.computed && (
              <>
                <label>
                  Function
                  <SelectField
                    label="Function"
                    value={step.computed.fn}
                    options={[...new Set([...Object.keys(COMPUTATIONS), step.computed.fn])].map((fn) => ({ value: fn, label: labelOf(fn) }))}
                    onChange={(fn) => fn && edit("Change function", (w) => setFunction(w, block.id, fn))}
                  />
                </label>
                <p className="muted">{describeFunction(step.computed.fn)}</p>
              </>
            )}
            {interaction && (
              <label>
                Observation
                <SelectField
                  label="Observation"
                  empty="None"
                  value={step.observationRef}
                  options={(interaction.observations ?? []).map((o) => ({ value: o.id, label: nameOf(graph, o.id) }))}
                  onChange={(v) => patch("Set Observation", "observationRef", v)}
                />
              </label>
            )}
            {!step.computed && <label>
              State
              <SelectField label="State" empty={step.observationRef ? "From the Observation" : "Not set"} value={step.stateRef} options={graph.states.map((s) => ({ value: s.id, label: s.name }))} onChange={(v) => patch("Set State", "stateRef", v)} />
            </label>}
            <a href={appHref(slug, "object", [wf.id], { sel: wf.id })}>Edit all fields</a>
          </div>
        )}
        {block.kind !== "inputs" && !next && (
          <div>
            <h3>{step ? "Inputs" : "Outputs"}</h3>
            <ul className="port-list">
              {block.inputs.map((p) => (
                <InputRow key={`${block.id}:${p.name}`} port={p} block={block} blocks={blocks} wf={wf} edit={edit} />
              ))}
            </ul>
            {!block.inputs.length && <p className="muted">{step ? (step.computed ? "This function takes no values." : "This request takes no values.") : "Connect a step's output to New output."}</p>}
          </div>
        )}
        {block.kind === "inputs" && (
          <div>
            <h3>Inputs</h3>
            <ul className="port-list">
              {(wf.inputs ?? []).map((i, n) => (
                <li key={i.name}>
                  <span className="port-label mono" title={i.name}>
                    {i.name}
                  </span>
                  <CheckField
                    label="Required"
                    checked={!!i.required}
                    onChange={(on) =>
                      edit(`Edit input ${i.name}`, (w) => {
                        const input = w.inputs![n]!;
                        if (on) input.required = true;
                        else delete input.required;
                      })
                    }
                  />
                  <button type="button" className="icon-btn tiny" aria-label={`Remove ${i.name}`} title="Remove" onClick={() => edit(`Remove input ${i.name}`, (w) => removeWorkflowInput(w, i.name))}>
                    <X size={11} />
                  </button>
                </li>
              ))}
            </ul>
            {editable && <TextField key={wf.inputs?.length ?? 0} label="Add an input" placeholder="Add an input…" mono value="" onCommit={(v) => v.trim() && edit("Add input", (w) => void addWorkflowInput(w, v.trim()))} />}
          </div>
        )}
        {step?.computed && !next && (
          <div>
            <h3>Result</h3>
            <p className="muted">
              Draw a line from <span className="mono">{RESULT}</span> to any later step. In an expression, write <span className="mono">{expressionFor({ stepId: step.stepId, name: RESULT })}</span>
            </p>
          </div>
        )}
        {step && !step.computed && !next && (
          <div>
            <h3>Outputs</h3>
            <ul className="port-list">
              {block.outputs.map((o) => (
                <li key={o.name} className={o.missing ? "warn" : undefined}>
                  <span className="port-label mono" title={o.name}>
                    {o.name}
                  </span>
                  {o.own ? (
                    <>
                      <span className="value">
                        <TextField
                          label={`Expression of ${o.name}`}
                          mono
                          value={o.expression}
                          options={responseValues(graph, step)}
                          onCommit={(v) => v.trim() && edit(`Edit output ${o.name}`, (w) => void (stepAt(w, block.id)!.outputs![o.name] = v.trim()))}
                        />
                      </span>
                      <button type="button" className="icon-btn tiny" aria-label={`Remove ${o.name}`} title="Remove" onClick={() => edit(`Remove output ${o.name}`, (w) => removeOutput(w, block.id, o.name))}>
                        <X size={11} />
                      </button>
                    </>
                  ) : (
                    <small className="muted">{o.missing ? "used by a later value, but not provided" : "from the Observation"}</small>
                  )}
                </li>
              ))}
            </ul>
            {editable && (
              <TextField
                key={block.outputs.length}
                label="Add an output"
                placeholder="Add from the response, e.g. $response.body#/id"
                mono
                value=""
                options={responseValues(graph, step).filter((v) => !Object.values(step.outputs ?? {}).includes(v))}
                onCommit={(v) => v.trim() && edit("Add output", (w) => addOutput(w, block.id, v.trim(), block.outputs.filter((o) => !o.missing).map((o) => o.name)))}
              />
            )}
          </div>
        )}
      </fieldset>
    </section>
  );
}
