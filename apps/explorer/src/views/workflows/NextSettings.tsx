import type { Action, Graph, Workflow } from "@wasms/core";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { CriterionEditor } from "../../editors/CriterionEditor";
import { TextField } from "../../editors/fields";
import { evidenceRefs } from "../../model/vocab";
import type { Doc } from "../../model/edit";
import type { Edit } from "./BlockSettings";
import { stepAt, type Block } from "./model";
import { addRule, moveRule, removeRule, setCriteria, setOtherwise, setRetry, setTarget, split, targetOf, type Outcome } from "./rules";

interface Props {
  graph: Graph;
  wf: Workflow;
  block: Block;
  edit: Edit;
}

/** What a step does next: what counts as success, and the rules for success and for failure. */
export function NextSettings({ graph, wf, block, edit }: Props) {
  const step = block.step!;
  const observation = step.observationRef ? graph.observation(step.observationRef)?.observation : undefined;
  const evidence = observation ? evidenceRefs(observation as unknown as Doc) : [];
  return (
    <>
      <div>
        <h3>It succeeds if</h3>
        {step.computed ? <p className="muted">The computation gives a value. It fails if a value it reads is missing or cannot be used, or if it finds nothing.</p> : <CriterionEditor
          label="Success criteria"
          value={step.successCriteria ?? []}
          evidence={evidence}
          onChange={(v) =>
            edit("Edit success criteria", (w) => {
              const s = stepAt(w, block.id)!;
              if (v.length) s.successCriteria = v;
              else delete s.successCriteria;
            })
          }
        />}
      </div>
      <Rules outcome="onSuccess" title="When it succeeds" {...{ graph, wf, block, edit, evidence }} />
      <Rules outcome="onFailure" title="When it fails" {...{ graph, wf, block, edit, evidence }} />
    </>
  );
}

function Rules({ graph, wf, block, edit, evidence, outcome, title }: Props & { evidence: string[]; outcome: Outcome; title: string }) {
  const step = block.step!;
  const siblings = block.teardown ? (wf.teardown ?? []) : wf.steps;
  const at = Number(block.id.split("/")[1]);
  const next = siblings[at + 1]?.stepId;
  const { rules, otherwise } = split(step[outcome]);
  const inherited = !step[outcome]?.length && !!wf[outcome]?.length;
  const fallback = inherited ? "Follow the Workflow's own rules" : outcome === "onFailure" ? "Stop: the Workflow fails" : next ? `Continue to ${next}` : "Finish";
  const first = siblings.find((s) => s !== step)?.stepId;
  const targets = (current?: Action) => (
    <>
      <optgroup label="Go to">
        {siblings
          .filter((s) => s !== step || current?.stepId === s.stepId)
          .map((s) => (
            <option key={s.stepId} value={`step:${s.stepId}`}>
              Go to {s.stepId}
            </option>
          ))}
        {current?.type === "goto" && current.stepId && !siblings.some((s) => s.stepId === current.stepId) && <option value={targetOf(current)}>Go to {current.stepId} (not found)</option>}
      </optgroup>
      <option value="end">{outcome === "onSuccess" ? "End the Workflow: success" : "End the Workflow: failure"}</option>
      {/* Computing again from the same values gives the same failure. */}
      {(!step.computed || current?.type === "retry") && <option value="retry">Retry this step</option>}
      <optgroup label="Run another Workflow">
        {graph.workflows
          .filter((w) => w.id !== wf.id || current?.workflowRef === w.id)
          .map((w) => (
            <option key={w.id} value={`workflow:${w.id}`}>
              Run {w.name}
            </option>
          ))}
        {current?.workflowRef && !graph.has(current.workflowRef) && <option value={targetOf(current)}>Run {current.workflowRef} (not found)</option>}
      </optgroup>
    </>
  );
  const retry = (a: Action, i: number) =>
    a.type === "retry" && (
      <span className="retry-fields">
        up to
        <TextField label={`${title}: retries`} type="number" className="narrow" value={a.retryLimit} onCommit={(v) => edit("Edit retries", (w) => setRetry(w, block.id, outcome, i, "retryLimit", whole(v)))} />
        times, waiting
        <TextField label={`${title}: seconds between retries`} type="number" className="narrow" value={a.retryAfter} onCommit={(v) => edit("Edit retries", (w) => setRetry(w, block.id, outcome, i, "retryAfter", positive(v)))} />
        seconds
      </span>
    );
  // A rule that always applies hides everything after it.
  const stop = rules.findIndex((r) => !r.criteria?.length);
  return (
    <div>
      <h3>{title}</h3>
      <ol className="rules">
        {rules.map((r, i) => (
          <li key={i} aria-label={`${title}: rule ${i + 1}`}>
            <div className="rule-head">
              <strong>{r.criteria?.length ? (i ? "Else if" : "If") : "Always"}</strong>
              <span className="spacer" />
              <button type="button" className="icon-btn tiny" aria-label={`Move rule ${i + 1} up`} title="Move up" disabled={i === 0} onClick={() => edit("Move rule", (w) => moveRule(w, block.id, outcome, i, i - 1))}>
                <ArrowUp size={11} />
              </button>
              <button type="button" className="icon-btn tiny" aria-label={`Move rule ${i + 1} down`} title="Move down" disabled={i === rules.length - 1} onClick={() => edit("Move rule", (w) => moveRule(w, block.id, outcome, i, i + 1))}>
                <ArrowDown size={11} />
              </button>
              <button type="button" className="icon-btn tiny" aria-label={`Remove rule ${i + 1}`} title="Remove" onClick={() => edit("Remove rule", (w) => removeRule(w, block.id, outcome, i))}>
                <X size={11} />
              </button>
            </div>
            <CriterionEditor label={`Conditions of rule ${i + 1}`} value={r.criteria ?? []} evidence={evidence} onChange={(v) => edit("Edit condition", (w) => setCriteria(w, block.id, outcome, i, v))} />
            <select aria-label={`${title}: rule ${i + 1} then`} value={targetOf(r)} onChange={(e) => edit("Edit rule", (w) => setTarget(w, block.id, outcome, i, e.target.value))}>
              {targets(r)}
            </select>
            {retry(r, i)}
            {stop >= 0 && i > stop && <small className="v-mapped">Never reached: rule {stop + 1} always applies.</small>}
          </li>
        ))}
      </ol>
      <label>
        {rules.length ? "Otherwise" : "Then"}
        <select aria-label={`${title}: otherwise`} value={otherwise ? targetOf(otherwise) : ""} onChange={(e) => edit("Edit otherwise", (w) => setOtherwise(w, block.id, outcome, e.target.value || undefined))}>
          <option value="">{fallback}</option>
          {targets(otherwise)}
        </select>
      </label>
      {otherwise && retry(otherwise, rules.length)}
      {otherwise && stop >= 0 && <small className="v-mapped">Never reached: rule {stop + 1} always applies.</small>}
      {/* A failed computation has no value for a condition to look at. */}
      {!(step.computed && outcome === "onFailure") && <button type="button" className="btn small add-rule" onClick={() => edit("Add rule", (w) => addRule(w, block.id, outcome, outcome === "onFailure" ? "retry" : first ? `step:${first}` : "end"))}>
        <Plus size={12} /> Add a condition
      </button>}
    </div>
  );
}

const positive = (text: string) => (text.trim() && Number(text) >= 0 ? Number(text) : undefined);
const whole = (text: string) => {
  const n = positive(text);
  return n === undefined ? undefined : Math.round(n);
};
