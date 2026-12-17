// Graph linter. Rules and levels are specified in docs/lint-rules.md.
//   error       the graph is broken
//   mapped      the graph is usable but incomplete for people
//   scan-ready  what automated testing still needs
import { ExpressionError, expressionsIn, parseTemplate } from "./expressions.js";
import { registries } from "./generated/registries.js";
import { Graph } from "./graph.js";
import { isId, typeOfId } from "./ids.js";
import { interactionSignature } from "./signature.js";
import type {
  DocumentBase,
  GraphqlRepresentation,
  HttpParameter,
  Input,
  Interaction,
  Interface,
  Principal,
  ShapeDocument,
  SoapRepresentation,
  State,
  Workflow,
  WorkflowStep,
} from "./types.js";
import { validateDocument } from "./validate.js";

export type LintLevel = "error" | "mapped" | "scan-ready";

export interface LintFinding {
  rule: string;
  level: LintLevel;
  message: string;
  /** Document the problem is in. */
  id?: string;
  /** JSON Pointer inside that document. */
  path?: string;
  source?: string;
  suggestion?: string;
}

export interface LintOptions {
  /** Highest level to report: "error" reports errors only; "scan-ready" reports everything. */
  level?: LintLevel;
  /** Skip JSON Schema validation (when the caller has already done it). */
  skipSchema?: boolean;
}

export const LINT_RULES: Record<string, { level: LintLevel; title: string }> = {
  "WASMS-L001": { level: "error", title: "Document fails its JSON Schema" },
  "WASMS-L002": { level: "error", title: "Reference does not resolve" },
  "WASMS-L003": { level: "error", title: "Duplicate identifier" },
  "WASMS-L004": { level: "error", title: "Interaction protocol differs from its Interface" },
  "WASMS-L005": { level: "error", title: "Two Interactions on one Interface share a signature" },
  "WASMS-L006": { level: "error", title: "Path tokens and path parameters differ" },
  "WASMS-L007": { level: "error", title: "Input names an unknown parameter" },
  "WASMS-L008": { level: "error", title: "Input Shape conflicts with its parameter's Shape" },
  "WASMS-L009": { level: "error", title: "Undeclared Observation Variable" },
  "WASMS-L010": { level: "error", title: "Invalid runtime expression" },
  "WASMS-L011": { level: "error", title: "Literal value recorded for a secret Shape" },
  "WASMS-L012": { level: "error", title: "Workflow step problem (duplicate or unknown stepId)" },
  "WASMS-L013": { level: "error", title: "$session used without a matching establishedBy output" },
  "WASMS-L014": { level: "error", title: "More than one Application in the graph" },
  "WASMS-L015": { level: "error", title: "Observation reference does not belong to the step's Interaction" },
  "WASMS-L016": { level: "error", title: "$steps reference to an unknown step or output" },
  "WASMS-L101": { level: "mapped", title: "Missing description" },
  "WASMS-L102": { level: "mapped", title: "Term not in registry" },
  "WASMS-L103": { level: "mapped", title: "Inferred assertion not verified" },
  "WASMS-L104": { level: "mapped", title: "State Roles differ from its Principal's Roles" },
  "WASMS-L105": { level: "mapped", title: "Standalone Shape is never used" },
  "WASMS-L106": { level: "mapped", title: "Observation has no disposition" },
  "WASMS-L107": { level: "mapped", title: "Shape is still opaque" },
  "WASMS-L108": { level: "mapped", title: "Interface has no Interactions" },
  "WASMS-L201": { level: "scan-ready", title: "Interaction has no Observations" },
  "WASMS-L202": { level: "scan-ready", title: "No signature identifies a denied response" },
  "WASMS-L203": { level: "scan-ready", title: "State with a Principal has no way to authenticate" },
  "WASMS-L204": { level: "scan-ready", title: "State-changing method without a safety level" },
  "WASMS-L205": { level: "scan-ready", title: "Applicable State never observed (authorization coverage gap)" },
  "WASMS-L206": { level: "scan-ready", title: "Observed assertion without evidence" },
  "WASMS-L207": { level: "scan-ready", title: "Target Scope has no baseUrl" },
};

const ORDER: Record<LintLevel, number> = { error: 0, mapped: 1, "scan-ready": 2 };

/** Vocabulary fields and the registry each draws from. */
const VOCAB_FIELDS: Array<{ match: (path: string[]) => boolean; registry: string }> = [
  { match: (p) => p.at(-1) === "semantic", registry: "semantics" },
  { match: (p) => p.at(-1) === "standardFlow", registry: "standard-flows" },
  { match: (p) => p.length === 1 && p[0] === "code", registry: "finding-codes" },
  { match: (p) => p.at(-2) === "credential" && p.at(-1) === "type", registry: "credential-types" },
  { match: (p) => p.at(-1) === "dimension", registry: "context-dimensions" },
  { match: (p) => p.at(-3) === "requiredClientTraits" && p.at(-1) === "type", registry: "client-trait-types" },
  { match: (p) => p.at(-3) === "sinks" && p.at(-1) === "type", registry: "sink-types" },
  { match: (p) => p.at(-3) === "technologies" && p.at(-1) === "name", registry: "technologies" },
  { match: (p) => p.at(-1) === "technology", registry: "technologies" },
  { match: (p) => p.at(-1) === "fn", registry: "computed-functions" },
  { match: (p) => p.at(-2) === "encodings" || (p.at(-3) === "encodings" && p.at(-1) === "encoding"), registry: "encodings" },
];

function vocabulary(name: string): { terms: Set<string>; aliases: Map<string, string> } {
  const entries = (registries[name]?.entries ?? []) as Array<{ term: string; aliases?: string[] }>;
  const terms = new Set(entries.map((e) => e.term));
  const aliases = new Map<string, string>();
  for (const e of entries) for (const a of e.aliases ?? []) aliases.set(a.toLowerCase(), e.term);
  return { terms, aliases };
}

function walk(value: unknown, path: string[], visit: (value: unknown, path: string[]) => void): void {
  visit(value, path);
  if (Array.isArray(value)) value.forEach((v, i) => walk(v, [...path, String(i)], visit));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, [...path, k], visit);
}

const ptr = (path: string[]) => "/" + path.map((p) => p.replace(/~/g, "~0").replace(/\//g, "~1")).join("/");

function pathTokens(path: string): string[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
}

interface ParamInfo {
  name: string;
  shapeRef?: string;
}

function parametersOf(interaction: Interaction): ParamInfo[] {
  const rep = interaction.representation as Record<string, unknown>;
  switch (interaction.protocol) {
    case "rest":
    case "document":
      return (rep.parameters as HttpParameter[] | undefined) ?? [];
    case "graphql": {
      const g = rep as unknown as GraphqlRepresentation;
      return [...(g.variables ?? []), ...(g.headers ?? [])];
    }
    case "soap":
      return (rep as unknown as SoapRepresentation).parameters ?? [];
    default:
      return (rep.parameters as ParamInfo[] | undefined) ?? [];
  }
}

export function lintGraph(graph: Graph, options: LintOptions = {}): LintFinding[] {
  const max = ORDER[options.level ?? "scan-ready"];
  const out: LintFinding[] = [];
  const report = (rule: string, message: string, at: { id?: string; path?: string } = {}, suggestion?: string) => {
    const def = LINT_RULES[rule]!;
    if (ORDER[def.level] > max) return;
    out.push({ rule, level: def.level, message, ...at, source: at.id ? graph.sourceOf(at.id) : undefined, ...(suggestion ? { suggestion } : {}) });
  };

  for (const p of graph.problems) {
    if (p.code === "duplicate-id") report("WASMS-L003", p.message, { id: p.id });
    else report("WASMS-L001", p.message, {});
  }

  // L001 schema
  if (!options.skipSchema) {
    for (const [id, { doc }] of graph.documents) {
      const result = validateDocument(doc);
      for (const e of result.errors) report("WASMS-L001", e.message, { id, path: e.path });
    }
  }

  if (graph.all("application").length > 1) report("WASMS-L014", "a graph holds exactly one Application");

  const vocabs = new Map<string, ReturnType<typeof vocabulary>>();
  const usedShapes = new Set<string>();

  for (const [id, { doc }] of graph.documents) {
    // L002 references, L010 expressions, L102 vocabulary
    walk(doc, [], (value, path) => {
      const key = path.at(-1);
      if (typeof value === "string") {
        if (key !== "id" && isId(value) && !graph.has(value)) {
          report("WASMS-L002", `${value} (${typeOfId(value)}) does not exist`, { id, path: ptr(path) });
        }
        if (key === "shapeRef" || (path.at(-2) === "shapeRefs")) usedShapes.add(value);
        const isExpressionField =
          key === "expression" || key === "context" || (path.at(-2) === "outputs" && (value.startsWith("$") || value.includes("{$")));
        if (isExpressionField) {
          try {
            parseTemplate(value);
          } catch (err) {
            report("WASMS-L010", (err as ExpressionError).message, { id, path: ptr(path) });
          }
        }
        for (const v of VOCAB_FIELDS) {
          if (!v.match(path)) continue;
          if (value.startsWith("x-")) break;
          let vocab = vocabs.get(v.registry);
          if (!vocab) vocabs.set(v.registry, (vocab = vocabulary(v.registry)));
          if (!vocab.terms.has(value)) {
            const alias = vocab.aliases.get(value.toLowerCase());
            report("WASMS-L102", `'${value}' is not in registry/${v.registry}.json`, { id, path: ptr(path) }, alias ? `use '${alias}'` : undefined);
          }
          break;
        }
      }
      if (key === "kind" && value === "opaque") report("WASMS-L107", "Shape kind is opaque", { id, path: ptr(path) });
    });

    const base = doc as DocumentBase;
    if (!base.description) report("WASMS-L101", `${typeOfId(id)} '${base.name}' has no description`, { id, path: "/description" });
    if (base.provenance?.origin === "inferred" && !base.provenance.verified) report("WASMS-L103", "inferred and not yet verified", { id, path: "/provenance" });
    if (base.provenance?.origin === "observed" && !base.provenance.evidence?.length && typeOfId(id) !== "interaction") {
      report("WASMS-L206", "observed but no evidence linked", { id, path: "/provenance" });
    }
  }

  const shapes = new Map(graph.shapes.map((s) => [s.id, s]));

  // Interfaces and Interactions
  for (const iface of graph.interfaces) {
    const interactions = graph.interactionsOf(iface.id);
    if (!interactions.length) report("WASMS-L108", `Interface '${iface.name}' has no Interactions`, { id: iface.id });
    const seen = new Map<string, string>();
    for (const interaction of interactions) {
      const sig = interactionSignature(interaction);
      const other = seen.get(sig);
      if (other) report("WASMS-L005", `same signature as ${other}: ${sig}`, { id: interaction.id, path: "/representation" });
      else seen.set(sig, interaction.id);
    }
    for (const state of graph.applicableStates(iface)) {
      const observed = interactions.some((i) => i.observations?.some((o) => o.stateRef === state.id));
      if (interactions.length && !observed) report("WASMS-L205", `State '${state.name}' is never observed on Interface '${iface.name}'`, { id: iface.id });
    }
  }

  for (const interaction of graph.interactions) lintInteraction(graph, interaction, shapes, report);

  // States
  for (const state of graph.states) lintState(graph, state, report);

  // Workflows
  for (const wf of graph.workflows) lintWorkflow(graph, wf, report);

  // Shapes: unused, secret literals handled per Input
  for (const shape of graph.shapes) {
    if (!usedShapes.has(shape.id)) report("WASMS-L105", `Shape '${shape.name}' is not referenced`, { id: shape.id });
  }

  for (const scope of graph.targetScopes) if (!scope.baseUrl) report("WASMS-L207", `Target Scope '${scope.name}' has no baseUrl`, { id: scope.id });

  return out.sort((a, b) => ORDER[a.level] - ORDER[b.level] || a.rule.localeCompare(b.rule));
}

type Report = (rule: string, message: string, at?: { id?: string; path?: string }, suggestion?: string) => void;

function lintInteraction(graph: Graph, interaction: Interaction, shapes: Map<string, ShapeDocument>, report: Report) {
  const id = interaction.id;
  const iface = graph.get(interaction.interfaceRef) as Interface | undefined;
  if (iface && iface.protocol !== interaction.protocol) {
    report("WASMS-L004", `protocol ${interaction.protocol} but Interface is ${iface.protocol}`, { id, path: "/protocol" });
  }
  const rep = interaction.representation as { path?: string; method?: string; parameters?: HttpParameter[] };
  if ((interaction.protocol === "rest" || interaction.protocol === "document") && rep.path) {
    const tokens = new Set(pathTokens(rep.path));
    const params = new Set((rep.parameters ?? []).filter((p) => p.in === "path").map((p) => p.name));
    const missing = [...tokens].filter((t) => !params.has(t));
    const extra = [...params].filter((p) => !tokens.has(p));
    if (missing.length || extra.length) {
      report("WASMS-L006", `path tokens without parameters: [${missing.join(", ")}]; path parameters without tokens: [${extra.join(", ")}]`, { id, path: "/representation/path" });
    }
  }
  const params = new Map(parametersOf(interaction).map((p) => [p.name, p]));
  const observations = interaction.observations ?? [];
  if (!observations.length) report("WASMS-L201", `Interaction '${interaction.name}' has no Observations`, { id });
  if (rep.method && !["GET", "HEAD", "OPTIONS"].includes(rep.method) && !interaction.safety) {
    report("WASMS-L204", `${rep.method} Interaction has no safety level`, { id, path: "/safety" });
  }
  observations.forEach((o, oi) => {
    const base = `/observations/${oi}`;
    if (!o.disposition) report("WASMS-L106", `Observation ${o.id} has no disposition`, { id, path: base });
    if (o.disposition === "denied") {
      const hasSig = !!o.response?.signature?.length || !!iface?.defaultSignatures?.denied?.length;
      if (!hasSig) report("WASMS-L202", `denied Observation ${o.id} has no response signature and the Interface has no default denied signature`, { id, path: `${base}/response` });
    }
    const declared = new Set((o.variables ?? []).map((v) => v.name));
    (o.inputs ?? []).forEach((input, ii) => lintInput(input, `${base}/inputs/${ii}`, id, params, declared, shapes, report));
    for (const [vi, v] of (o.variables ?? []).entries()) {
      if (v.expression) checkVars(v.expression, declared, id, `${base}/variables/${vi}/expression`, report);
    }
  });
}

function lintInput(
  input: Input,
  path: string,
  id: string,
  params: Map<string, ParamInfo> | undefined,
  declared: Set<string>,
  shapes: Map<string, ShapeDocument>,
  report: Report,
) {
  let shapeRef = input.shapeRef;
  if (input.parameter && params) {
    const param = params.get(input.parameter);
    if (!param) report("WASMS-L007", `no parameter named '${input.parameter}'`, { id, path: `${path}/parameter` });
    else if (input.shapeRef && param.shapeRef && input.shapeRef !== param.shapeRef) {
      report("WASMS-L008", `Input Shape ${input.shapeRef} differs from parameter Shape ${param.shapeRef}`, { id, path: `${path}/shapeRef` });
    } else shapeRef = shapeRef ?? param.shapeRef;
  }
  if (input.variable && !declared.has(input.variable)) report("WASMS-L009", `Variable '${input.variable}' is not declared`, { id, path: `${path}/variable` });
  if (input.expression) checkVars(input.expression, declared, id, `${path}/expression`, report);
  if (input.literal !== undefined && shapeRef && shapes.get(shapeRef)?.tracking === "secret") {
    report("WASMS-L011", `literal recorded for secret Shape ${shapeRef}; use an expression ($secrets…) or external source`, { id, path: `${path}/literal` });
  }
}

function checkVars(expression: string, declared: Set<string>, id: string, path: string, report: Report) {
  try {
    for (const e of expressionsIn(expression)) {
      if (e.root === "vars" && e.path[0] && !declared.has(e.path[0])) report("WASMS-L009", `$vars.${e.path[0]} is not declared`, { id, path });
    }
  } catch {
    /* reported by L010 */
  }
}

function lintState(graph: Graph, state: State, report: Report) {
  const id = state.id;
  const principal = state.principalRef ? (graph.get(state.principalRef) as Principal | undefined) : undefined;
  if (principal) {
    const a = new Set(state.roleRefs ?? []);
    const b = new Set(principal.roleRefs ?? []);
    if (a.size !== b.size || [...a].some((r) => !b.has(r))) report("WASMS-L104", `roles differ from Principal '${principal.name}'`, { id, path: "/roleRefs" });
    if (!state.establishedBy && !state.request?.inputs?.length) {
      report("WASMS-L203", `State '${state.name}' has a Principal but neither an establishedBy Workflow nor request inputs`, { id });
    }
  }
  const wf = state.establishedBy ? (graph.get(state.establishedBy.workflowRef) as Workflow | undefined) : undefined;
  (state.request?.inputs ?? []).forEach((input, i) => {
    const path = `/request/inputs/${i}`;
    if (!input.expression) return;
    try {
      for (const e of expressionsIn(input.expression)) {
        if (e.root !== "session") continue;
        const name = e.path[0];
        if (!wf) report("WASMS-L013", "$session used but the State has no establishedBy Workflow", { id, path: `${path}/expression` });
        else if (!name || !(name in (wf.outputs ?? {}))) report("WASMS-L013", `Workflow '${wf.name}' has no output '${name ?? ""}'`, { id, path: `${path}/expression` });
      }
    } catch {
      /* L010 */
    }
  });
}

function lintWorkflow(graph: Graph, wf: Workflow, report: Report) {
  const id = wf.id;
  const all: Array<[WorkflowStep, string]> = [
    ...wf.steps.map((s, i) => [s, `/steps/${i}`] as [WorkflowStep, string]),
    ...(wf.teardown ?? []).map((s, i) => [s, `/teardown/${i}`] as [WorkflowStep, string]),
  ];
  const ids = new Set<string>();
  for (const [step, path] of all) {
    if (ids.has(step.stepId)) report("WASMS-L012", `duplicate stepId '${step.stepId}'`, { id, path: `${path}/stepId` });
    ids.add(step.stepId);
    if (step.observationRef && step.interactionRef) {
      const owner = graph.observation(step.observationRef);
      if (owner && owner.interaction.id !== step.interactionRef) {
        report("WASMS-L015", `Observation ${step.observationRef} belongs to ${owner.interaction.id}, not ${step.interactionRef}`, { id, path: `${path}/observationRef` });
      }
    }
  }
  // Outputs each step makes available: its own outputs plus its Observation's.
  const stepOutputs = new Map<string, Set<string>>();
  for (const [step] of all) {
    const names = new Set(Object.keys(step.outputs ?? {}));
    const owner = step.observationRef ? graph.observation(step.observationRef) : undefined;
    for (const o of owner?.observation.outputs ?? []) names.add(o.name);
    stepOutputs.set(step.stepId, names);
  }
  const checkSteps = (expr: string, path: string) => {
    let parsed;
    try {
      parsed = expressionsIn(expr);
    } catch {
      return; // L010
    }
    for (const e of parsed) {
      if (e.root !== "steps") continue;
      const [stepId, kind, name] = e.path;
      const outputs = stepId ? stepOutputs.get(stepId) : undefined;
      if (!outputs) report("WASMS-L016", `no step '${stepId ?? ""}'`, { id, path });
      else if (kind === "outputs" && name && !outputs.has(name)) report("WASMS-L016", `step '${stepId}' has no output '${name}'`, { id, path });
    }
  };
  for (const [step, path] of all) {
    (step.bindings ?? []).forEach((bd, bi) => bd.expression && checkSteps(bd.expression, `${path}/bindings/${bi}/expression`));
    for (const [k, v] of Object.entries(step.outputs ?? {})) checkSteps(v, `${path}/outputs/${k}`);
  }
  for (const [k, v] of Object.entries(wf.outputs ?? {})) checkSteps(v, `/outputs/${k}`);
  for (const [step, path] of all) {
    for (const [ai, a] of [...(step.onSuccess ?? []), ...(step.onFailure ?? [])].entries()) {
      if (a.stepId && !ids.has(a.stepId)) report("WASMS-L012", `action targets unknown step '${a.stepId}'`, { id, path: `${path}/actions/${ai}` });
    }
  }
}

/** Highest level present in a result set, for exit codes. */
export function worstLevel(findings: LintFinding[]): LintLevel | undefined {
  return findings.reduce<LintLevel | undefined>((worst, f) => (worst === undefined || ORDER[f.level] < ORDER[worst] ? f.level : worst), undefined);
}
