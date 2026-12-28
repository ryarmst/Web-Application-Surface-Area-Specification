import type { Action, Criterion, Workflow, WorkflowStep } from "@wasms/core";
import { freeName, RESULT, stepAt, type BlockId } from "./model";

/**
 * What a step does next. The spec keeps an ordered list of actions for success
 * and one for failure, and the first whose criteria hold fires. The editor
 * shows each list as IF rules with a final "otherwise": a last action without criteria.
 */
export type Outcome = "onSuccess" | "onFailure";
export const OUTCOMES: Outcome[] = ["onSuccess", "onFailure"];

/** Where a rule leads, as one text for menus: `end`, `retry`, `step:<stepId>` or `workflow:<id>`. */
export type Target = string;

export const targetOf = (a: Action): Target => (a.type === "goto" ? (a.workflowRef ? `workflow:${a.workflowRef}` : `step:${a.stepId ?? ""}`) : a.type);

export const conditional = (a: Action) => !!a.criteria?.length;

/** The IF rules of a list and its "otherwise". */
export function split(actions: Action[] | undefined): { rules: Action[]; otherwise?: Action } {
  const all = actions ?? [];
  const last = all.at(-1);
  return last && !conditional(last) ? { rules: all.slice(0, -1), otherwise: last } : { rules: all };
}

const baseName = (a: Pick<Action, "type" | "stepId">) => (a.type === "goto" && a.stepId ? `goto-${a.stepId}` : a.type);

/** An action for a target. A name the editor gave follows the target; one a person wrote is kept. */
function actionTo(target: Target, others: Action[], old?: Action): Action {
  const [kind, ...rest] = target.split(":");
  const to = rest.join(":");
  const type = kind === "end" || kind === "retry" ? kind : "goto";
  const next: Action = { name: "", type };
  if (kind === "step") next.stepId = to;
  if (kind === "workflow") next.workflowRef = to;
  if (type === "retry") {
    next.retryLimit = old?.retryLimit ?? 3;
    if (old?.retryAfter !== undefined) next.retryAfter = old.retryAfter;
  }
  if (old?.criteria?.length) next.criteria = old.criteria;
  const written = old && old.name.replace(/\d+$/, "") !== baseName(old).replace(/\d+$/, "");
  next.name = written ? old.name : freeName(baseName(next), others.filter((a) => a !== old).map((a) => a.name));
  return next;
}

function change(wf: Workflow, id: BlockId, outcome: Outcome, edit: (list: Action[], all: Action[], step: WorkflowStep) => void): void {
  const step = stepAt(wf, id);
  if (!step) return;
  const list = [...(step[outcome] ?? [])];
  edit(list, [...(step.onSuccess ?? []), ...(step.onFailure ?? [])], step);
  if (list.length) step[outcome] = list;
  else delete step[outcome];
}

/**
 * Adds an IF rule before the "otherwise". Its condition is a starting point to
 * edit: a computation's result, or the step's own success condition, so that it never contradicts it.
 */
export function addRule(wf: Workflow, id: BlockId, outcome: Outcome, target: Target): void {
  change(wf, id, outcome, (list, all, step) => {
    const success = step.successCriteria?.find((c) => (c.type ?? "simple") === "simple")?.condition;
    const condition = step.computed ? `$steps.${step.stepId}.outputs.${RESULT} == 1` : outcome === "onSuccess" ? (success ?? "$statusCode == 200") : "$statusCode == 500";
    list.splice(split(list).rules.length, 0, { ...actionTo(target, all), criteria: [{ condition }] });
  });
}

export function setTarget(wf: Workflow, id: BlockId, outcome: Outcome, at: number, target: Target): void {
  change(wf, id, outcome, (list, all) => {
    if (list[at]) list[at] = actionTo(target, all, list[at]);
  });
}

/** Sets a rule's conditions. Without any it always applies, which the spec writes as no criteria at all. */
export function setCriteria(wf: Workflow, id: BlockId, outcome: Outcome, at: number, criteria: Criterion[]): void {
  change(wf, id, outcome, (list) => {
    if (!list[at]) return;
    const { criteria: _old, ...rest } = list[at];
    list[at] = criteria.length ? { ...rest, criteria } : rest;
  });
}

export function setRetry(wf: Workflow, id: BlockId, outcome: Outcome, at: number, key: "retryLimit" | "retryAfter", value: number | undefined): void {
  change(wf, id, outcome, (list) => {
    if (!list[at]) return;
    const next = { ...list[at] };
    if (value === undefined) delete next[key];
    else next[key] = value;
    list[at] = next;
  });
}

export function moveRule(wf: Workflow, id: BlockId, outcome: Outcome, at: number, to: number): void {
  change(wf, id, outcome, (list) => {
    const [rule] = list.splice(at, 1);
    if (rule) list.splice(to, 0, rule);
  });
}

export function removeRule(wf: Workflow, id: BlockId, outcome: Outcome, at: number): void {
  change(wf, id, outcome, (list) => void list.splice(at, 1));
}

/** Sets where a list ends up when no rule applies; undefined leaves it to the default. */
export function setOtherwise(wf: Workflow, id: BlockId, outcome: Outcome, target: Target | undefined): void {
  change(wf, id, outcome, (list, all) => {
    const { otherwise } = split(list);
    if (otherwise) list.pop();
    if (target) list.push(actionTo(target, all, otherwise));
  });
}

/** A condition as short as it reads clearly, for a block's narrow row. */
export const brief = (condition: string) => condition.replace(/\$statusCode/g, "status").replace(/\$response\./g, "").replace(/body#\//g, "").replace(/\$steps\.([\w-]+)\.outputs\./g, "$1.");

/** A rule's conditions as one text. */
export function conditionText(criteria: Criterion[] | undefined): string {
  return (criteria ?? []).map((c) => (c.type && c.type !== "simple" ? `${c.context ?? ""} ${c.type} ${c.condition}` : c.condition)).join(" and ");
}
