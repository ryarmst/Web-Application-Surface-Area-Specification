import type { Binding, ComputedValue, Graph, Interaction, JsonValue, Observation, Shape, ShapeRefOrInline, State, Workflow, WorkflowStep } from "@wasms/core";
import { operationOf } from "../../model/describe";
import type { Route } from "../graph/routes";
import { composeRequest } from "../composer/compose";
import { COMPUTATIONS, labelOf } from "./computations";
import { brief, conditional, conditionText, OUTCOMES, type Outcome } from "./rules";

/**
 * The Workflow editor's model: a Workflow as a row of blocks with input and
 * output ports, where each block and line goes, and the edits it makes.
 */

/** A block's id is where it is stored: the Workflow's `inputs` or `outputs`, `steps/<n>` or `teardown/<n>`. */
export type BlockId = string;

export interface InputPort {
  name: string;
  /** Where the value goes in the request. */
  where?: string;
  kind?: string;
  required: boolean;
  binding?: Binding;
  /** What supplies the value when the step does not. */
  fallback?: "Observation" | "State" | "Interaction";
  /** What a computation uses when the value is not set. */
  otherwise?: string;
  /** The values it accepts, when there are only a few. */
  options?: string[];
}

export interface OutputPort {
  name: string;
  /** Set on the step itself; otherwise it comes from the step's Observation. */
  own: boolean;
  expression?: string;
  /** Something reads it, but nothing provides it. */
  missing?: boolean;
}

/** A branch, end or retry after a step. */
export interface RuleRow {
  /** `onSuccess/<n>` or `onFailure/<n>`. */
  id: string;
  outcome: Outcome;
  when: string;
  /** The conditions in full. */
  condition: string;
  then: string;
  /** The block it goes to, when it goes to one that exists. */
  to?: BlockId;
  /** It goes to a step that does not exist, or an earlier rule always applies. */
  problem?: string;
}

export interface Block {
  id: BlockId;
  kind: "inputs" | "step" | "outputs";
  title: string;
  step?: WorkflowStep;
  number?: number;
  teardown?: boolean;
  verb?: string;
  target?: string;
  /** The object the block stands for. */
  ref?: string;
  as?: string;
  inputs: InputPort[];
  outputs: OutputPort[];
  rules: RuleRow[];
}

export interface Link {
  id: string;
  from: BlockId;
  output: string;
  to: BlockId;
  input: string;
  /** The value is the output itself, not text built around it, so the line can be removed. */
  exact: boolean;
  /** Read before the step that provides it has run. */
  late: boolean;
}

/** The one output of a computation. */
export const RESULT = "value";

export type Source = { name: string; stepId?: string };

const NAME = "[A-Za-z0-9_-]+";
const EXACT = new RegExp(`^\\$(?:inputs|steps\\.(${NAME})\\.outputs)\\.(${NAME})$`);
const ANY = new RegExp(`\\$(?:inputs|steps\\.(${NAME})\\.outputs)\\.(${NAME})`, "g");

export const expressionFor = (s: Source): string => (s.stepId ? `$steps.${s.stepId}.outputs.${s.name}` : `$inputs.${s.name}`);

/** The Workflow input or step output an expression is, when it is nothing else. */
export function exactSource(expression: string | undefined): Source | undefined {
  const m = expression ? EXACT.exec(expression) : null;
  return m ? { name: m[2]!, ...(m[1] ? { stepId: m[1] } : {}) } : undefined;
}

/** Every Workflow input and step output a value reads. */
function sourcesIn(value: unknown): Source[] {
  return [...JSON.stringify(value ?? null).matchAll(ANY)].map((m) => ({ name: m[2]!, ...(m[1] ? { stepId: m[1] } : {}) }));
}

function inputPorts(graph: Graph, step: WorkflowStep): InputPort[] {
  const ports = new Map<string, InputPort>();
  const bindings = new Map((step.bindings ?? []).map((b) => [b.target, b]));
  const called = step.workflowRef ? (graph.get(step.workflowRef) as Workflow | undefined) : undefined;
  for (const i of called?.inputs ?? []) ports.set(i.name, { name: i.name, required: !!i.required });
  const interaction = step.interactionRef ? (graph.get(step.interactionRef) as Interaction | undefined) : undefined;
  if (interaction) {
    const observation = interaction.observations?.find((o) => o.id === step.observationRef);
    const state = graph.get(step.stateRef ?? observation?.stateRef ?? "") as State | undefined;
    const named = (inputs: Observation["inputs"]) => new Set((inputs ?? []).flatMap((i) => [i.name, i.parameter, i.bodyPath]));
    const observed = named(observation?.inputs);
    const sent = named(state?.request?.inputs);
    for (const p of composeRequest(graph, { interaction, observationId: observation?.id, stateId: state?.id })?.parameters ?? []) {
      if (ports.has(p.name)) continue;
      const fallback = observed.has(p.name) ? "Observation" : sent.has(p.name) ? "State" : p.value !== undefined ? "Interaction" : undefined;
      ports.set(p.name, { name: p.name, where: p.where, required: p.required, ...(p.kind ? { kind: p.kind } : {}), ...(fallback ? { fallback } : {}) });
    }
  }
  for (const [name, binding] of bindings) ports.set(name, { ...(ports.get(name) ?? { name, required: false }), binding });
  return [...ports.values()];
}

/** A computation's arguments: those its function takes, then any others it was given. */
function argumentPorts(computed: ComputedValue): InputPort[] {
  const given = computed.args ?? {};
  const known = COMPUTATIONS[computed.fn]?.args ?? [];
  const port = (name: string, rest: Partial<InputPort>): InputPort => ({ name, required: false, ...rest, ...(given[name] ? { binding: { target: name, ...given[name] } } : {}) });
  return [
    ...known.map(({ name, required, ...rest }) => port(name, { required: !!required, ...rest })),
    ...Object.keys(given).filter((name) => !known.some((a) => a.name === name)).map((name) => port(name, {})),
  ];
}

function outputPorts(graph: Graph, step: WorkflowStep): OutputPort[] {
  if (step.computed) return [{ name: RESULT, own: false }];
  const own = Object.entries(step.outputs ?? {}).map(([name, expression]): OutputPort => ({ name, own: true, expression }));
  const observed = (step.observationRef ? graph.observation(step.observationRef)?.observation.outputs : undefined) ?? [];
  return [...own, ...observed.filter((o) => !step.outputs?.[o.name]).map((o): OutputPort => ({ name: o.name, own: false }))];
}

function ruleRows(graph: Graph, step: WorkflowStep, blockOf: Map<string, BlockId>): RuleRow[] {
  return OUTCOMES.flatMap((outcome) => {
    let always = false;
    return (step[outcome] ?? []).map((a, i): RuleRow => {
      const condition = conditionText(a.criteria);
      const failed = outcome === "onFailure";
      const when = condition ? `${failed ? "failed," : i ? "else if" : "if"} ${brief(step.computed ? condition.split(`$steps.${step.stepId}.outputs.`).join("") : condition)}` : failed ? "if failed" : i ? "else" : "then";
      const to = a.type === "goto" && a.stepId ? blockOf.get(a.stepId) : undefined;
      const then = a.type === "end" ? (failed ? "fail" : "end") : a.type === "retry" ? `retry${a.retryLimit === undefined ? "" : ` ${a.retryLimit}×`}` : a.workflowRef ? `run ${graph.get(a.workflowRef)?.name ?? a.workflowRef}` : (a.stepId ?? "");
      const problem = always ? "Never reached: an earlier rule always applies" : a.type === "goto" && a.stepId && !to ? `There is no step ${a.stepId}` : undefined;
      if (!conditional(a)) always = true;
      return { id: `${outcome}/${i}`, outcome, when, condition, then, ...(to ? { to } : {}), ...(problem ? { problem } : {}) };
    });
  });
}

/** Whether a step that succeeds can carry on to the next one. */
const carriesOn = (step: WorkflowStep) => !(step.onSuccess ?? []).some((a) => !conditional(a) && a.type !== "retry");

/** A Workflow as blocks in running order: its inputs, its steps, its cleanup steps, its outputs. */
export function blocksOf(graph: Graph, wf: Workflow): { blocks: Block[]; links: Link[] } {
  const blocks: Block[] = [{ id: "inputs", kind: "inputs", title: "Workflow inputs", inputs: [], outputs: (wf.inputs ?? []).map((i) => ({ name: i.name, own: true })), rules: [] }];
  const providers = new Map<string, Block>();
  for (const list of ["steps", "teardown"] as const) {
    const blockOf = new Map((wf[list] ?? []).map((s, i) => [s.stepId, `${list}/${i}`]));
    (wf[list] ?? []).forEach((step, i) => {
      const interaction = step.interactionRef ? (graph.get(step.interactionRef) as Interaction | undefined) : undefined;
      const { verb, target } = interaction ? operationOf(interaction) : step.computed ? { verb: undefined, target: labelOf(step.computed.fn) } : { verb: undefined, target: step.workflowRef ? `runs ${graph.get(step.workflowRef)?.name ?? step.workflowRef}` : "no Interaction" };
      const observation = step.observationRef ? graph.observation(step.observationRef)?.observation : undefined;
      const state = graph.get(step.stateRef ?? observation?.stateRef ?? "")?.name;
      const block: Block = {
        id: `${list}/${i}`,
        kind: "step",
        title: step.stepId,
        step,
        number: blocks.length,
        teardown: list === "teardown",
        verb,
        target,
        ref: [step.interactionRef, step.workflowRef].find((id) => id && graph.has(id)),
        ...(state ? { as: state } : {}),
        inputs: step.computed ? argumentPorts(step.computed) : inputPorts(graph, step),
        outputs: outputPorts(graph, step),
        rules: ruleRows(graph, step, blockOf),
      };
      if (!providers.has(step.stepId)) providers.set(step.stepId, block);
      blocks.push(block);
    });
  }
  blocks.push({
    id: "outputs",
    kind: "outputs",
    title: "Workflow outputs",
    inputs: Object.entries(wf.outputs ?? {}).map(([name, expression]) => ({ name, required: false, binding: { target: name, expression } })),
    outputs: [],
    rules: [],
  });

  const links: Link[] = [];
  const at = new Map(blocks.map((b, i) => [b.id, i]));
  const late = isLate(blocks);
  for (const to of blocks) {
    for (const port of to.inputs) {
      if (!port.binding) continue;
      const exact = !!exactSource(port.binding.expression);
      for (const s of sourcesIn(port.binding)) {
        const from = s.stepId ? providers.get(s.stepId) : blocks[0]!;
        const id = `${s.stepId ?? ""}.${s.name}>${to.id}:${port.name}`;
        if (!from || links.some((l) => l.id === id)) continue;
        if (!from.outputs.some((o) => o.name === s.name)) from.outputs.push({ name: s.name, own: false, missing: true });
        links.push({ id, from: from.id, output: s.name, to: to.id, input: port.name, exact, late: late(at.get(from.id)!, at.get(to.id)!) });
      }
    }
  }
  return { blocks, links };
}

/**
 * Whether a block reads a value before the block that provides it has run. A
 * branch back to the reader, from the provider or after it, makes a loop in which it has.
 */
export function isLate(blocks: Block[]): (provider: number, reader: number) => boolean {
  const at = new Map(blocks.map((b, i) => [b.id, i]));
  const jumps = blocks.flatMap((b, i) => b.rules.flatMap((r) => (r.to ? [{ from: i, to: at.get(r.to)! }] : [])));
  return (provider, reader) => provider >= reader && !jumps.some((j) => j.from >= provider && j.to <= reader);
}

// ----- placing -----

export const BLOCK_WIDTH = 220;
export const HEADER = 52;
export const ROW = 22;
/** Half a row, so an output never lines up with a neighbour's input and their lines cannot run over each other. */
export const DIVIDER = ROW / 2;
const LANE = 10;
/** Height at which the line for the running order joins the blocks. */
export const ORDER_Y = 18;
/** Inputs a block lists before it leaves out optional ones that are not set. */
const SHOW_ALL_BELOW = 10;

/** The rows a block shows; `more` counts the optional inputs left out. */
export function rowsOf(block: Block, editable: boolean): { inputs: InputPort[]; outputs: OutputPort[]; more: number; rules: RuleRow[]; adds?: "input" | "output" | "rule" } {
  const shown = block.inputs.length > SHOW_ALL_BELOW ? block.inputs.filter((p) => p.required || p.binding) : block.inputs;
  return {
    inputs: shown,
    outputs: block.outputs,
    more: block.inputs.length - shown.length,
    rules: block.rules,
    ...(editable && block.kind === "step" ? { adds: "rule" as const } : {}),
    ...(editable && block.kind === "inputs" ? { adds: "output" as const } : {}),
    ...(editable && block.kind === "outputs" ? { adds: "input" as const } : {}),
  };
}

export interface Placed {
  boxes: Map<BlockId, { x: number; y: number; width: number; height: number }>;
  routes: Map<string, Route>;
  /** Pairs of blocks, by the second one's place, that the running order joins. */
  order: number[];
}

/**
 * Places the blocks in one row and routes every line. Upright parts of a line
 * run in the gaps between blocks, and a line that passes a block runs below
 * them all, so none crosses a block. Branches run above the blocks and come
 * down on the step they go to. Each line has a lane of its own.
 */
export function place(blocks: Block[], links: Link[], editable: boolean): Placed {
  const rows = blocks.map((b) => rowsOf(b, editable));
  const index = new Map(blocks.map((b, i) => [b.id, i]));
  const inputRows = rows.map((r) => r.inputs.length + (r.more ? 1 : 0) + (r.adds === "input" ? 1 : 0));
  const outputRows = rows.map((r) => r.outputs.length + (r.adds === "output" ? 1 : 0));
  const ruleRowCounts = rows.map((r) => r.rules.length + (r.adds === "rule" ? 1 : 0));
  const heights = blocks.map((_, i) => HEADER + inputRows[i]! * ROW + (outputRows[i]! + ruleRowCounts[i]! ? DIVIDER + (outputRows[i]! + ruleRowCounts[i]!) * ROW : 0) + 6);
  const ends = links.map((l) => {
    const from = index.get(l.from)!;
    const to = index.get(l.to)!;
    return {
      link: l,
      from,
      to,
      y1: HEADER + inputRows[from]! * ROW + DIVIDER + rows[from]!.outputs.findIndex((o) => o.name === l.output) * ROW + ROW / 2,
      y2: HEADER + rows[to]!.inputs.findIndex((p) => p.name === l.input) * ROW + ROW / 2,
    };
  });
  const branches = blocks.flatMap((b, from) =>
    b.rules.flatMap((r, i) => (r.to && index.has(r.to) ? [{ id: ruleId(b.id, r.id), from, to: index.get(r.to)!, y: HEADER + (inputRows[from]! + outputRows[from]! + i) * ROW + DIVIDER + ROW / 2 }] : [])),
  );
  // Lanes per gap, where gap n is left of block n: lines leaving a block, then those straight to the next one, then branches, then those arriving.
  const lanes = new Map<string, number>();
  const counts = Array.from({ length: blocks.length + 1 }, (_, gap) => {
    const next = ends.filter((e) => e.from === gap - 1 && e.to === gap).sort((a, b) => b.y1 - a.y1);
    const leaving = ends.filter((e) => e.from === gap - 1 && e.to !== gap).sort((a, b) => b.y1 - a.y1);
    const arriving = ends.filter((e) => e.to === gap && e.from !== gap - 1).sort((a, b) => a.y2 - b.y2);
    [...leaving, ...next].forEach((e, i) => lanes.set(`${e.link.id}:out`, i));
    const up = branches.filter((b) => b.from === gap - 1);
    up.forEach((b, i) => lanes.set(b.id, leaving.length + next.length + i));
    arriving.forEach((e, i) => lanes.set(`${e.link.id}:in`, leaving.length + next.length + up.length + i));
    return leaving.length + next.length + up.length + arriving.length;
  });
  const starts: number[] = [];
  const boxes: Placed["boxes"] = new Map();
  let x = 0;
  blocks.forEach((b, i) => {
    starts[i] = x;
    x += Math.max(44, 32 + counts[i]! * LANE);
    boxes.set(b.id, { x, y: 0, width: BLOCK_WIDTH, height: heights[i]! });
    x += BLOCK_WIDTH;
  });
  starts[blocks.length] = x;
  const laneX = (gap: number, lane: number) => starts[gap]! + 20 + lane * LANE;

  const routes: Placed["routes"] = new Map();
  const below = Math.max(...heights) + 16;
  const long = ends.filter((e) => e.to !== e.from + 1).sort((a, b) => Math.abs(a.to - a.from) - Math.abs(b.to - b.from));
  for (const e of ends) {
    const right = boxes.get(e.link.from)!.x + BLOCK_WIDTH;
    const left = boxes.get(e.link.to)!.x;
    const out = laneX(e.from + 1, lanes.get(`${e.link.id}:out`)!);
    const points = [{ x: right, y: e.y1 }, { x: out, y: e.y1 }];
    if (e.to === e.from + 1) points.push({ x: out, y: e.y2 });
    else {
      const y = below + long.indexOf(e) * LANE;
      const into = laneX(e.to, lanes.get(`${e.link.id}:in`)!);
      points.push({ x: out, y }, { x: into, y }, { x: into, y: e.y2 });
    }
    points.push({ x: left, y: e.y2 });
    routes.set(e.link.id, { points, label: points[Math.floor(points.length / 2)]! });
  }
  const arrivals = new Map<number, number>();
  [...branches]
    .sort((a, b) => Math.abs(a.to - a.from) - Math.abs(b.to - b.from))
    .forEach((b, i) => {
      const nth = arrivals.get(b.to) ?? 0;
      arrivals.set(b.to, nth + 1);
      const up = laneX(b.from + 1, lanes.get(b.id)!);
      const down = boxes.get(blocks[b.to]!.id)!.x + 40 + (nth % 16) * LANE;
      const y = -16 - i * LANE;
      const points = [{ x: boxes.get(blocks[b.from]!.id)!.x + BLOCK_WIDTH, y: b.y }, { x: up, y: b.y }, { x: up, y }, { x: down, y }, { x: down, y: 0 }];
      routes.set(b.id, { points, label: points[2]! });
    });
  const order: number[] = [];
  for (let i = 1; i < blocks.length; i++) {
    // Cleanup and the outputs always follow; between steps, a rule may always lead elsewhere.
    const before = blocks[i - 1]!;
    if (before.step && blocks[i]!.step && before.teardown === blocks[i]!.teardown && !carriesOn(before.step)) continue;
    order.push(i);
    const points = [{ x: starts[i]!, y: ORDER_Y }, { x: boxes.get(blocks[i]!.id)!.x, y: ORDER_Y }];
    routes.set(orderId(i), { points, label: points[0]! });
  }
  return { boxes, routes, order };
}

export const orderId = (i: number) => `order:${i}`;
export const ruleId = (block: BlockId, rule: string) => `rule:${block}:${rule}`;

// ----- editing: each changes the Workflow it is given -----

const listOf = (wf: Workflow, id: BlockId): { list: WorkflowStep[]; at: number } => {
  const [name, n] = id.split("/");
  return { list: (name === "teardown" ? wf.teardown : wf.steps) ?? [], at: Number(n) };
};

export const stepAt = (wf: Workflow, id: BlockId): WorkflowStep | undefined => (/^(steps|teardown)\/\d+$/.test(id) ? listOf(wf, id).list[listOf(wf, id).at] : undefined);

const allSteps = (wf: Workflow) => [...wf.steps, ...(wf.teardown ?? [])];

/** `name`, or `name2`, `name3`… when it is taken. */
export function freeName(name: string, taken: string[]): string {
  if (!taken.includes(name)) return name;
  let n = 2;
  while (taken.includes(`${name}${n}`)) n++;
  return `${name}${n}`;
}

/** A name that expressions can refer to, from any text: "Create order" gives createOrder. */
export function identifier(text: string, otherwise: string): string {
  const words = text.replace(/\([^)]*\)/g, " ").match(/[A-Za-z0-9]+/g) ?? [];
  const joined = words.map((w, i) => (i ? w[0]!.toUpperCase() + w.slice(1) : w[0]!.toLowerCase() + w.slice(1))).join("");
  return /^[A-Za-z_]/.test(joined) ? joined : otherwise;
}

/** Adds an Interaction as a step at a place in the order, expecting its first allowed Observation, and returns the new block. */
export function addStep(wf: Workflow, interaction: Interaction, at = wf.steps.length): BlockId {
  const observation = interaction.observations?.find((o) => o.disposition === "allowed");
  wf.steps.splice(at, 0, {
    stepId: freeName(identifier(interaction.name, "step"), allSteps(wf).map((s) => s.stepId)),
    interactionRef: interaction.id,
    ...(observation ? { observationRef: observation.id } : {}),
  });
  return `steps/${at}`;
}

/** Adds a computation as a step at a place in the order, and returns the new block. */
export function addComputation(wf: Workflow, at = wf.steps.length): BlockId {
  wf.steps.splice(at, 0, { stepId: freeName("compute", allSteps(wf).map((s) => s.stepId)), computed: { fn: "extract" } });
  return `steps/${at}`;
}

/** Changes what a computation does. The value it works on stays connected, and so do arguments both functions take. */
export function setFunction(wf: Workflow, id: BlockId, fn: string): void {
  const computed = stepAt(wf, id)?.computed;
  if (!computed || computed.fn === fn) return;
  const old = computed.args ?? {};
  const main = (f: string) => COMPUTATIONS[f]?.args.find((a) => a.required)?.name;
  const args: NonNullable<ComputedValue["args"]> = {};
  for (const a of COMPUTATIONS[fn]?.args ?? []) {
    const value = old[a.name === main(fn) ? (main(computed.fn) ?? a.name) : a.name];
    if (value && !(a.options && "literal" in value && !a.options.includes(String(value.literal)))) args[a.name] = value;
  }
  stepAt(wf, id)!.computed = { fn, ...(Object.keys(args).length ? { args } : {}) };
}

/** Moves a step within its own list and returns its new block. */
export function moveStep(wf: Workflow, id: BlockId, to: number): BlockId {
  const { list, at } = listOf(wf, id);
  const target = Math.max(0, Math.min(list.length - 1, to));
  const [step] = list.splice(at, 1);
  if (step) list.splice(target, 0, step);
  return `${id.split("/")[0]}/${target}`;
}

function setArgument(step: WorkflowStep, name: string, value: { literal: JsonValue } | { expression: string } | undefined): void {
  const args = { ...step.computed!.args };
  if (value) args[name] = value;
  else delete args[name];
  step.computed = { fn: step.computed!.fn, ...(Object.keys(args).length ? { args } : {}) };
}

/** Drops the values that are exactly an output `gone` matches. Returns how many. */
function disconnect(wf: Workflow, gone: (s: Source) => boolean): number {
  let count = 0;
  const reads = (expression?: string) => {
    const s = exactSource(expression);
    return !!s && gone(s) && ++count > 0;
  };
  for (const step of allSteps(wf)) {
    const kept = step.bindings?.filter((b) => !reads(b.expression));
    if (kept?.length) step.bindings = kept;
    else delete step.bindings;
    for (const [name, arg] of Object.entries(step.computed?.args ?? {})) if ("expression" in arg && reads(arg.expression)) setArgument(step, name, undefined);
  }
  const outputs = Object.entries(wf.outputs ?? {}).filter(([, e]) => !reads(e));
  if (outputs.length) wf.outputs = Object.fromEntries(outputs);
  else delete wf.outputs;
  return count;
}

/** Removes a step, the connections that read from it and the branches to it. Returns how many of those went. */
export function removeStep(wf: Workflow, id: BlockId): number {
  const { list, at } = listOf(wf, id);
  const [step] = list.splice(at, 1);
  if (wf.teardown && !wf.teardown.length) delete wf.teardown;
  // Another step may, wrongly, have the same id; then the readers keep that one.
  if (!step || allSteps(wf).some((s) => s.stepId === step.stepId)) return 0;
  let branches = 0;
  for (const holder of [wf, ...allSteps(wf)])
    for (const outcome of OUTCOMES) {
      const kept = holder[outcome]?.filter((a) => a.stepId !== step.stepId);
      if (!kept) continue;
      branches += holder[outcome]!.length - kept.length;
      if (kept.length) holder[outcome] = kept;
      else delete holder[outcome];
    }
  return branches + disconnect(wf, (s) => s.stepId === step.stepId);
}

/** Rewrites every text in place, except in the free-text description. */
function rewrite(value: unknown, change: (text: string) => string): void {
  if (!value || typeof value !== "object") return;
  const holder = value as Record<string, unknown>;
  for (const [k, v] of Object.entries(holder)) {
    if (k === "description") continue;
    if (typeof v === "string") holder[k] = change(v);
    else rewrite(v, change);
  }
}

/** Renames a step, with everything in the Workflow that refers to it. */
export function renameStep(wf: Workflow, id: BlockId, name: string): void {
  const step = stepAt(wf, id);
  if (!step || step.stepId === name) return;
  const old = step.stepId;
  step.stepId = name;
  if (allSteps(wf).some((s) => s.stepId === old)) return;
  rewrite(wf, (t) => t.replace(new RegExp(`\\$steps\\.${old}(?=\\.)`, "g"), () => `$steps.${name}`));
  for (const s of [wf, ...allSteps(wf)]) for (const a of [...(s.onSuccess ?? []), ...(s.onFailure ?? [])]) {
    if (a.stepId !== old) continue;
    a.stepId = name;
    // The name the editor gives a branch follows its step.
    if (a.name === `goto-${old}`) a.name = `goto-${name}`;
  }
}

/** Sets what fills an input; undefined leaves it to the Observation or State. */
export function setInput(wf: Workflow, id: BlockId, target: string, value: { literal: JsonValue } | { expression: string } | undefined): void {
  if (id === "outputs") {
    const outputs = { ...wf.outputs };
    if (value && "expression" in value) outputs[target] = value.expression;
    else delete outputs[target];
    if (Object.keys(outputs).length) wf.outputs = outputs;
    else delete wf.outputs;
    return;
  }
  const step = stepAt(wf, id);
  if (!step) return;
  if (step.computed) return setArgument(step, target, value);
  const bindings = [...(step.bindings ?? [])];
  const at = bindings.findIndex((b) => b.target === target);
  if (!value) {
    if (at >= 0) bindings.splice(at, 1);
  } else {
    const old = bindings[at];
    bindings[at < 0 ? bindings.length : at] = { target, ...(old?.description ? { description: old.description } : {}), ...value };
  }
  if (bindings.length) step.bindings = bindings;
  else delete step.bindings;
}

/** The source an output port stands for. */
export function sourceOf(wf: Workflow, id: BlockId, name: string): Source {
  const step = stepAt(wf, id);
  return step ? { stepId: step.stepId, name } : { name };
}

/** The port that adds an input to, or an output from, the Workflow when a line is drawn to it. No real name has a `+`. */
export const NEW_PORT = "+";

/** Connects an output to an input. The Workflow's own `+` ports are named after the other end. */
export function connect(wf: Workflow, from: BlockId, output: string, to: BlockId, input: string): void {
  if (output === NEW_PORT && input === NEW_PORT) return;
  const name = output === NEW_PORT ? addWorkflowInput(wf, input) : output;
  const target = input === NEW_PORT ? freeName(output, Object.keys(wf.outputs ?? {})) : input;
  setInput(wf, to, target, { expression: expressionFor(sourceOf(wf, from, name)) });
}

export function addWorkflowInput(wf: Workflow, name: string): string {
  const free = freeName(/^[A-Za-z_][\w-]*$/.test(name) ? name : identifier(name, "input"), (wf.inputs ?? []).map((i) => i.name));
  wf.inputs = [...(wf.inputs ?? []), { name: free, required: true }];
  return free;
}

/** Removes a Workflow input and the connections that read it. */
export function removeWorkflowInput(wf: Workflow, name: string): void {
  wf.inputs = wf.inputs?.filter((i) => i.name !== name);
  if (!wf.inputs?.length) delete wf.inputs;
  disconnect(wf, (s) => !s.stepId && s.name === name);
}

/** Adds an output taken from a step's response, named after the end of its expression. */
export function addOutput(wf: Workflow, id: BlockId, expression: string, taken: string[]): void {
  const step = stepAt(wf, id);
  if (!step) return;
  const last = expression.split(/[/.#]/).filter(Boolean).at(-1) ?? "";
  step.outputs = { ...step.outputs, [freeName(identifier(last, "output"), taken)]: expression };
}

/** Removes an output a step sets, and the connections that read it. */
export function removeOutput(wf: Workflow, id: BlockId, name: string): void {
  const step = stepAt(wf, id);
  if (!step?.outputs) return;
  delete step.outputs[name];
  if (!Object.keys(step.outputs).length) delete step.outputs;
  disconnect(wf, (s) => s.stepId === step.stepId && s.name === name);
}

/** Expressions for the values a step's recorded response is known to hold. */
export function responseValues(graph: Graph, step: WorkflowStep): string[] {
  const response = step.observationRef ? graph.observation(step.observationRef)?.observation.response : undefined;
  const resolve = (s: ShapeRefOrInline | undefined) => (s?.shapeRef ? (graph.get(s.shapeRef) as Shape | undefined) : s?.shape);
  const body = resolve(response?.body) as { kind?: string; properties?: Array<{ key?: string }> } | undefined;
  const fields = body?.kind === "json-object" ? (body.properties ?? []).flatMap((p) => (p.key ? [`$response.body#/${p.key.replace(/~/g, "~0").replace(/\//g, "~1")}`] : [])) : [];
  return [...fields, ...(response?.headers ?? []).map((h) => `$response.header.${h.name}`), "$response.body", "$statusCode"];
}
