// Graph linter. Rules and levels are specified in docs/lint-rules.md.
//   error       the graph is broken
//   mapped      the graph is usable but incomplete for people
//   scan-ready  what automated testing still needs
import { contradictoryAccessRules } from "./access.js";
import { criterionError } from "./criteria.js";
import { ExpressionError, expressionsIn, parseTemplate } from "./expressions.js";
import { registries } from "./generated/registries.js";
import { shapeMismatches } from "./fit.js";
import { Graph } from "./graph.js";
import { isId, typeOfId } from "./ids.js";
import { declaredParameters, isOutbound, protocolInfo } from "./protocols.js";
import { interactionSignature } from "./signature.js";
import type {
  AuthScheme,
  Criterion,
  DocumentBase,
  HttpParameter,
  Input,
  Interaction,
  Interface,
  ParameterDefault,
  Principal,
  Shape,
  ShapeDocument,
  State,
  Technology,
  Workflow,
  WorkflowStep,
} from "./types.js";
import { validateDocument } from "./validate.js";
import { walkModel } from "./walk.js";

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
  /**
   * Hashes of the evidence exchanges available (sha256:<hex>). When given, every
   * evidence reference must name one of them (WASMS-L002).
   */
  evidence?: Set<string>;
  /**
   * Known secret values (passwords, keys, tokens) from the secret store. Any string
   * in a document that contains one is reported (WASMS-L019). Values shorter than
   * 6 characters are ignored.
   */
  secretValues?: Iterable<string>;
}

export const LINT_RULES: Record<string, { level: LintLevel; title: string }> = {
  "WASMS-L001": { level: "error", title: "Document fails its JSON Schema" },
  "WASMS-L002": { level: "error", title: "Reference does not resolve" },
  "WASMS-L003": { level: "error", title: "Duplicate identifier" },
  "WASMS-L004": { level: "error", title: "Interaction protocol differs from its Interface" },
  "WASMS-L005": { level: "error", title: "Two Interactions on one Interface share a signature" },
  "WASMS-L006": { level: "error", title: "Path tokens and path parameters differ" },
  "WASMS-L007": { level: "error", title: "Input or Technology names an unknown parameter" },
  "WASMS-L008": { level: "error", title: "Input Shape conflicts with its parameter's Shape" },
  "WASMS-L009": { level: "error", title: "Undeclared Observation Variable" },
  "WASMS-L010": { level: "error", title: "Invalid runtime expression" },
  "WASMS-L011": { level: "error", title: "Literal value recorded for a secret Shape" },
  "WASMS-L012": { level: "error", title: "Workflow step problem (duplicate or unknown stepId)" },
  "WASMS-L013": { level: "error", title: "$session used without a matching establishedBy output" },
  "WASMS-L014": { level: "error", title: "More than one Application in the graph" },
  "WASMS-L015": { level: "error", title: "Observation reference does not belong to the named Interaction" },
  "WASMS-L016": { level: "error", title: "$steps reference to an unknown step or output" },
  "WASMS-L017": { level: "error", title: "$steps used outside a Workflow" },
  "WASMS-L018": { level: "error", title: "Invalid Criterion" },
  "WASMS-L019": { level: "error", title: "Secret value written into the graph" },
  "WASMS-L020": { level: "error", title: "Computation step reads a request, response or session" },
  "WASMS-L021": { level: "error", title: "Custom protocol signature names a missing member" },
  "WASMS-L022": { level: "error", title: "Parameter default conflicts with its Shape" },
  "WASMS-L023": { level: "error", title: "Outbound Interaction is linked the wrong way" },
  "WASMS-L024": { level: "error", title: "Transport is not one the protocol allows" },
  "WASMS-L101": { level: "mapped", title: "Missing description" },
  "WASMS-L102": { level: "mapped", title: "Term not in registry" },
  "WASMS-L103": { level: "mapped", title: "Inferred assertion not verified" },
  "WASMS-L104": { level: "mapped", title: "State Roles differ from its Principal's Roles" },
  "WASMS-L105": { level: "mapped", title: "Standalone Shape is never used" },
  "WASMS-L106": { level: "mapped", title: "Observation has no disposition" },
  "WASMS-L107": { level: "mapped", title: "Shape is still opaque" },
  "WASMS-L108": { level: "mapped", title: "Interface has no Interactions" },
  "WASMS-L109": { level: "mapped", title: "Intended-access rules contradict each other" },
  "WASMS-L110": { level: "mapped", title: "Operation contradicts the safety level" },
  "WASMS-L201": { level: "scan-ready", title: "Interaction has no Observations" },
  "WASMS-L202": { level: "scan-ready", title: "No signature identifies a denied or unauthenticated response" },
  "WASMS-L203": { level: "scan-ready", title: "State with a Principal has no way to authenticate" },
  "WASMS-L204": { level: "scan-ready", title: "State-changing method without a safety level" },
  "WASMS-L205": { level: "scan-ready", title: "Applicable State never observed (authorization coverage gap)" },
  "WASMS-L206": { level: "scan-ready", title: "Observed assertion without evidence" },
  "WASMS-L207": { level: "scan-ready", title: "Target Scope has no baseUrl" },
  "WASMS-L208": { level: "scan-ready", title: "Auth Scheme of a Workflow-established session has no session check" },
  "WASMS-L209": { level: "scan-ready", title: "No working request: no Observation got through and a required parameter has no default" },
  "WASMS-L210": { level: "scan-ready", title: "No Observation shows the stated operation" },
  "WASMS-L211": { level: "scan-ready", title: "Outbound Interaction used where a request is sent" },
  "WASMS-L212": { level: "scan-ready", title: "Extension value that this tool does not understand" },
  "WASMS-L213": { level: "scan-ready", title: "Target Scope is named after its address" },
};

/** Actions that only read, and actions that change something: what `safety` can contradict (WASMS-L110). */
const READING = new Set(["read", "search"]);
const CHANGING = new Set(["create", "update", "delete", "state-change", "side-effect"]);

const ORDER: Record<LintLevel, number> = { error: 0, mapped: 1, "scan-ready": 2 };

/** Vocabulary fields and the registry each draws from. */
const VOCAB_FIELDS: Array<{ match: (path: string[], docType: string | undefined) => boolean; registry: string }> = [
  { match: (p, t) => t === "control" && p.length === 1 && p[0] === "type", registry: "control-types" },
  { match: (p, t) => t === "authScheme" && p.length === 1 && p[0] === "type", registry: "auth-scheme-types" },
  { match: (p) => p.at(-1) === "semantic", registry: "semantics" },
  { match: (p) => p.at(-1) === "standardFlow", registry: "standard-flows" },
  { match: (p) => p.length === 1 && p[0] === "code", registry: "finding-codes" },
  { match: (p) => p.at(-2) === "credential" && p.at(-1) === "type", registry: "credential-types" },
  { match: (p) => p.at(-1) === "dimension", registry: "context-dimensions" },
  { match: (p) => p.at(-3) === "requiredClientTraits" && p.at(-1) === "type", registry: "client-trait-types" },
  { match: (p) => p.at(-3) === "sinks" && p.at(-1) === "type", registry: "sink-types" },
  { match: (p, t) => t === "technology" && p.length === 1 && p[0] === "product", registry: "technologies" },
  { match: (p, t) => t === "technology" && p.length === 1 && p[0] === "category", registry: "technology-categories" },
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

/** Dispositions of a request that did its work, whose inputs are therefore values that work (WASMS-L209). */
const WORKED = new Set(["allowed", "redirected", "partial"]);

const EVIDENCE_HASH = /^sha256:[0-9a-f]{64}$/;
const walk = walkModel;

/** Well-known credential formats, matched in every string outside recorded responses (WASMS-L019). */
const SECRET_PATTERNS: Array<[string, RegExp]> = [
  ["JSON Web Token", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["AWS access key id", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["Stripe-style secret", /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,}/],
  ["webhook signing secret", /\bwhsec_[A-Za-z0-9_]{6,}/],
  ["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{20,}/],
  ["Slack token", /\bxox[abpr]-[A-Za-z0-9-]{10,}/],
];

/**
 * Every string in a document with its path, including data fields, except those
 * under a recorded `response` (observed server output may hold session values).
 */
function walkStrings(value: unknown, path: string[], visit: (value: string, path: string[]) => void): void {
  if (path.at(-1) === "response") return;
  if (typeof value === "string") visit(value, path);
  else if (Array.isArray(value)) value.forEach((v, i) => walkStrings(v, [...path, String(i)], visit));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walkStrings(v, [...path, k], visit);
}

const ptr = (path: string[]) => "/" + path.map((p) => p.replace(/~/g, "~0").replace(/\//g, "~1")).join("/");

function pathTokens(path: string): string[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
}

export interface ParamInfo {
  name: string;
  in?: string;
  presence?: string;
  default?: ParameterDefault;
  shapeRef?: string;
  shape?: Shape;
}

/** Root expressions in a criterion or other free text, found by pattern rather than by parsing. */
function looseRefs(text: string): Array<{ root: string; path: string[] }> {
  return [...text.matchAll(/\$(steps|vars|session)((?:\.[A-Za-z0-9_-]+)+)/g)].map((m) => ({ root: m[1]!, path: m[2]!.slice(1).split(".") }));
}

/** Expressions a Criterion refers to: its context is parsed; its condition is scanned. */
function criterionRefs(c: Criterion): Array<{ root: string; path: string[] }> {
  const out: Array<{ root: string; path: string[] }> = [];
  if (c.context) {
    try {
      out.push(...expressionsIn(c.context));
    } catch {
      /* L010 */
    }
  }
  out.push(...looseRefs(c.condition));
  return out;
}

/** What a `simple` Criterion's condition reads of an exchange or Principal, which criterionRefs leaves out. */
function exchangeRefs(c: Criterion): Array<{ root: string; path: string[] }> {
  if (c.type && c.type !== "simple") return [];
  return [...c.condition.replace(/"[^"]*"|'[^']*'/g, "").matchAll(/\$(request|response|principal|statusCode|url|method)\b/g)].map((m) => ({ root: m[1]!, path: [] }));
}

/** Header, cookie and query names that carry credentials when given as literals in a State. */
const CREDENTIAL_NAME = /authorization|cookie|token|session|sess|sid|api[-_]?key|secret|password|passwd|credential|jwt|bearer/i;

/** The parameters an Interaction declares, whatever its protocol (registry/protocols.json says where they are). */
export const parametersOf = (interaction: Interaction): ParamInfo[] => declaredParameters<ParamInfo>(interaction);

/** Whether a name is only the address: the base URL, its host, or its host and port. */
function isAddressOf(name: string, baseUrl: string): boolean {
  const plain = name.trim().toLowerCase().replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return false;
  }
  return [baseUrl.toLowerCase().replace(/\/+$/, ""), url.host, url.hostname, url.origin].includes(plain);
}

export function lintGraph(graph: Graph, options: LintOptions = {}): LintFinding[] {
  const max = ORDER[options.level ?? "scan-ready"];
  const out: LintFinding[] = [];
  const report = (rule: string, message: string, at: { id?: string; path?: string; source?: string } = {}, suggestion?: string) => {
    const def = LINT_RULES[rule]!;
    if (ORDER[def.level] > max) return;
    const source = at.source ?? (at.id ? graph.sourceOf(at.id) : undefined);
    out.push({ rule, level: def.level, message, ...at, source, ...(suggestion ? { suggestion } : {}) });
  };

  for (const p of graph.problems) {
    if (p.code === "duplicate-id") report("WASMS-L003", p.message, { id: p.id, source: p.source });
    else report("WASMS-L001", p.message, { source: p.source });
  }

  // L001 schema
  if (!options.skipSchema) {
    for (const [id, { doc }] of graph.documents) {
      const result = validateDocument(doc);
      for (const e of result.errors) report("WASMS-L001", e.message, { id, path: e.path });
    }
  }

  if (graph.all("application").length > 1) report("WASMS-L014", "a graph holds exactly one Application");

  // L019 secret values in document text. Secret handles ($secrets.<handle>, secretRef) name
  // secrets without containing them, so a handle that spells out a value is not reported.
  // A value that follows "/" or "." is part of a handle path (acme/customer-a-pass), not the value itself.
  const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const secretValues = [...new Set(options.secretValues ?? [])]
    .filter((v) => v.length >= 6)
    .map((v) => new RegExp(`(?<![\\w./-])${escapeRe(v)}(?![\\w-])`));
  for (const [id, { doc }] of graph.documents) {
    walkStrings(doc, [], (value, path) => {
      const key = path.at(-1);
      const text = key === "secretRef" ? "" : value.replace(/\$secrets\.[^\s"'`{}]+/g, "");
      const known = secretValues.find((re) => re.test(text));
      if (known) {
        report("WASMS-L019", "a known secret value appears in the graph; refer to it with $secrets.<handle> or describe it without the value", { id, path: ptr(path) });
        return;
      }
      const pattern = SECRET_PATTERNS.find(([, re]) => re.test(text));
      if (pattern) report("WASMS-L019", `text contains what looks like a ${pattern[0]}; refer to it with $secrets.<handle>`, { id, path: ptr(path) });
    });
  }

  const vocabs = new Map<string, ReturnType<typeof vocabulary>>();
  const usedShapes = new Set<string>();

  for (const [id, { doc }] of graph.documents) {
    const docType = typeOfId(id);
    // L002 references, L010 expressions, L017 $steps outside Workflows, L102 vocabulary
    walk(doc, [], (value, path) => {
      const key = path.at(-1);
      if (typeof value === "string") {
        if (key !== "id" && isId(value) && !graph.has(value)) {
          report("WASMS-L002", `${value} (${typeOfId(value)}) does not exist`, { id, path: ptr(path) });
        }
        if (key === "shapeRef" || (path.at(-2) === "shapeRefs")) usedShapes.add(value);
        if (options.evidence && EVIDENCE_HASH.test(value) && path.includes("evidence") && !options.evidence.has(value)) {
          report("WASMS-L002", `evidence ${value} is not in evidence/`, { id, path: ptr(path) });
        }
        const isExpressionField =
          key === "expression" || key === "context" || (path.at(-2) === "outputs" && (value.startsWith("$") || value.includes("{$")));
        if (isExpressionField) {
          try {
            const parsed = parseTemplate(value);
            if (docType !== "workflow" && parsed.some((part) => "expression" in part && part.expression.root === "steps")) {
              report("WASMS-L017", "$steps only resolves inside a Workflow; bind the value in the Workflow step instead", { id, path: ptr(path) });
            }
          } catch (err) {
            report("WASMS-L010", (err as ExpressionError).message, { id, path: ptr(path) });
          }
        }
        for (const v of VOCAB_FIELDS) {
          if (!v.match(path, docType)) continue;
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
      // A document other than a Shape can have a `kind` of its own, as a Finding does.
      const isShapeKind = key === "kind" && (path.length > 1 || docType === "shape");
      if (isShapeKind && value === "opaque") report("WASMS-L107", "Shape kind is opaque", { id, path: ptr(path) });
      if (isShapeKind && typeof value === "string" && value.startsWith("x-")) {
        report("WASMS-L212", `Shape Kind ${value} is an extension: tools keep the Shape and cannot check or build its values`, { id, path: ptr(path) });
      }
      // Only Criteria have a string `condition`.
      if (value && typeof value === "object" && !Array.isArray(value) && typeof (value as Criterion).condition === "string") {
        const problem = criterionError(value as Criterion);
        if (problem) report("WASMS-L018", problem, { id, path: ptr(path) });
      }
    });

    const base = doc as DocumentBase;
    if (!base.description) report("WASMS-L101", `${typeOfId(id)} '${base.name}' has no description`, { id, path: "/description" });
    const provenanceChecks = (prov: DocumentBase["provenance"] | undefined, path: string, needsEvidence: boolean) => {
      if (prov?.origin === "inferred" && !prov.verified) report("WASMS-L103", "inferred and not yet verified", { id, path });
      if (needsEvidence && prov?.origin === "observed" && !prov.evidence?.length) report("WASMS-L206", "observed but no evidence linked", { id, path });
    };
    // An Interaction's evidence lives on its Observations, which may override its provenance.
    // A Technology's is on its indicators.
    const evidenced = docType === "interaction" || (docType === "technology" && !!(doc as Technology).indicators?.some((i) => i.evidence?.length));
    provenanceChecks(base.provenance, "/provenance", !evidenced);
    if (docType === "interaction") {
      ((doc as Interaction).observations ?? []).forEach((o, oi) => provenanceChecks(o.provenance, `/observations/${oi}/provenance`, true));
      // A rule of intended access can have provenance of its own (ADR 0034, amendment). It is a statement, so it needs no evidence.
      ((doc as Interaction).intendedAccess ?? []).forEach((r, ri) => provenanceChecks(r?.provenance, `/intendedAccess/${ri}/provenance`, false));
    }
  }

  const shapes = new Map(graph.shapes.map((s) => [s.id, s]));

  // Interfaces and Interactions
  for (const iface of graph.interfaces) {
    const interactions = graph.interactionsOf(iface.id);
    if (!interactions.length) report("WASMS-L108", `Interface '${iface.name}' has no Interactions`, { id: iface.id });
    // L024: the registry says which transports a protocol has. A custom protocol may name any.
    const allowed = protocolInfo(iface.protocol)?.transports as readonly string[] | undefined;
    if (iface.transport !== undefined && allowed && !allowed.includes(iface.transport)) {
      report("WASMS-L024", `transport ${iface.transport} is not one of ${iface.protocol}'s: ${allowed.join(", ")}`, { id: iface.id, path: "/transport" });
    }
    // L023: an Interface is one side of the traffic, so its Interactions have one direction.
    const outbound = interactions.filter(isOutbound);
    if (outbound.length && outbound.length < interactions.length) {
      for (const i of outbound) report("WASMS-L023", `Interface '${iface.name}' also has inbound Interactions; put outbound ones on an Interface of the receiving side`, { id: i.id, path: "/direction" });
    }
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
  for (const state of graph.states) lintState(graph, state, shapes, report);

  // Workflows
  for (const wf of graph.workflows) lintWorkflow(graph, wf, report);

  // Technologies
  for (const technology of graph.technologies) {
    technology.appliesTo?.parameters?.forEach((p, i) => {
      const interaction = graph.get(p.interactionRef) as Interaction | undefined;
      if (interaction && !parametersOf(interaction).some((x) => x.name === p.parameter)) {
        report("WASMS-L007", `no parameter named '${p.parameter}' on '${interaction.name}'`, { id: technology.id, path: `/appliesTo/parameters/${i}/parameter` });
      }
    });
  }

  // Auth Schemes
  for (const scheme of graph.authSchemes) {
    const check = scheme.sessionCheck;
    if (check?.observationRef) {
      const owner = graph.observation(check.observationRef);
      if (owner && owner.interaction.id !== check.interactionRef) {
        report("WASMS-L015", `Observation ${check.observationRef} belongs to ${owner.interaction.id}, not ${check.interactionRef}`, { id: scheme.id, path: "/sessionCheck/observationRef" });
      }
    }
    const checked = check ? (graph.get(check.interactionRef) as Interaction | undefined) : undefined;
    if (checked && isOutbound(checked)) report("WASMS-L211", `sessionCheck names '${checked.name}', which the Application sends and no tool can`, { id: scheme.id, path: "/sessionCheck/interactionRef" });
    const established = graph.states.some((st) => st.authSchemeRef === scheme.id && !!st.establishedBy);
    if (established && !check) {
      report("WASMS-L208", `Auth Scheme '${scheme.name}' has Workflow-established sessions but no sessionCheck; a scanner cannot tell an expired session from a denial`, { id: scheme.id, path: "/sessionCheck" });
    }
  }

  // Shapes: unused, secret literals handled per Input
  for (const shape of graph.shapes) {
    if (!usedShapes.has(shape.id)) report("WASMS-L105", `Shape '${shape.name}' is not referenced`, { id: shape.id });
  }

  for (const scope of graph.targetScopes) {
    if (!scope.baseUrl) report("WASMS-L207", `Target Scope '${scope.name}' has no baseUrl`, { id: scope.id });
    else if (isAddressOf(scope.name, scope.baseUrl)) {
      report("WASMS-L213", `Target Scope '${scope.name}' is named after its address; name it by its role, such as "Shop API", so that a tool can find it when the address differs`, { id: scope.id, path: "/name" });
    }
  }

  return out.sort((a, b) => ORDER[a.level] - ORDER[b.level] || a.rule.localeCompare(b.rule));
}

type Report = (rule: string, message: string, at?: { id?: string; path?: string }, suggestion?: string) => void;

function lintInteraction(graph: Graph, interaction: Interaction, shapes: Map<string, ShapeDocument>, report: Report) {
  const id = interaction.id;
  const iface = graph.get(interaction.interfaceRef) as Interface | undefined;
  if (iface && iface.protocol !== interaction.protocol) {
    report("WASMS-L004", `protocol ${interaction.protocol} but Interface is ${iface.protocol}`, { id, path: "/protocol" });
  }
  if (!protocolInfo(interaction.protocol)) {
    // A custom protocol may name the members that make its signature (docs/protocols.md#custom-protocols-x-).
    const custom = interaction.representation as unknown as Record<string, unknown>;
    if (custom.signature !== undefined) {
      const names = Array.isArray(custom.signature) ? custom.signature : [];
      if (!names.length) report("WASMS-L021", "signature must be a list of member names of the representation", { id, path: "/representation/signature" });
      for (const [ni, name] of names.entries()) {
        if (typeof name !== "string" || name === "signature" || !Object.hasOwn(custom, name) || names.indexOf(name) !== ni) {
          report("WASMS-L021", `signature names '${String(name)}', which is ${names.indexOf(name) !== ni ? "named twice" : "not a member of the representation"}`, { id, path: `/representation/signature/${ni}` });
        }
      }
    }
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
  // A tool never sends an outbound request, so it needs no guardrail.
  if (rep.method && !["GET", "HEAD", "OPTIONS"].includes(rep.method) && !interaction.safety && !isOutbound(interaction)) {
    report("WASMS-L204", `${rep.method} Interaction has no safety level`, { id, path: "/safety" });
  }
  // L023: what causes an outbound Interaction is inbound, and only an outbound one is caused.
  const outbound = isOutbound(interaction);
  (Array.isArray(interaction.triggeredBy) ? interaction.triggeredBy : []).forEach((ref, ti) => {
    const cause = graph.get(ref) as Interaction | undefined;
    if (!outbound) report("WASMS-L023", "triggeredBy is for an Interaction with direction outbound", { id, path: `/triggeredBy/${ti}` });
    else if (cause && isOutbound(cause)) report("WASMS-L023", `'${cause.name}' is outbound itself; name the inbound Interaction that starts the chain`, { id, path: `/triggeredBy/${ti}` });
  });
  const action = interaction.operation?.action;
  if (action && interaction.safety) {
    if (READING.has(action) && interaction.safety === "destructive") report("WASMS-L110", `operation '${action}' only reads, but safety is destructive`, { id, path: "/operation/action" });
    if (CHANGING.has(action) && interaction.safety === "safe") report("WASMS-L110", `operation '${action}' changes something, but safety is safe`, { id, path: "/operation/action" });
  }
  if (action) {
    const effects = new Set(observations.filter((o) => o.disposition === "allowed").flatMap((o) => (o.outcomes ?? []).map((x) => x.effect)));
    if (effects.size && !effects.has(action)) {
      report("WASMS-L210", `the operation is '${action}', but the outcomes of the allowed Observations are ${[...effects].join(", ")}`, { id, path: "/operation/action" });
    }
  }
  for (const [first, second] of contradictoryAccessRules(interaction)) {
    report("WASMS-L109", `intendedAccess rules ${first + 1} and ${second + 1} name the same \`who\` and disagree`, { id, path: `/intendedAccess/${second}` });
  }
  for (const member of protocolInfo(interaction.protocol)?.parameters ?? []) {
    const list = (interaction.representation as unknown as Record<string, unknown>)[member.member];
    (Array.isArray(list) ? (list as ParamInfo[]) : []).forEach((param, pi) => {
      if (typeof param?.in === "string" && param.in.startsWith("x-")) {
        report("WASMS-L212", `parameter '${param.name}' is sent in ${param.in}, an extension: tools keep the parameter and do not send it`, { id, path: `/representation/${member.member}/${pi}/in` });
      }
    });
  }
  // Parameter defaults: a value for a request that no Observation describes (docs/materialization.md#requests-from-defaults).
  const info = protocolInfo(interaction.protocol);
  const members = info?.parameters.map((p) => p.member) ?? ["parameters"];
  const lists = interaction.representation as unknown as Record<string, unknown>;
  for (const member of members) {
    if (!Array.isArray(lists[member])) continue;
    (lists[member] as ParamInfo[]).forEach((param, pi) => {
      const def = param?.default;
      if (!def || typeof def !== "object") return;
      const path = `/representation/${member}/${pi}/default`;
      const shape = param.shape ?? (param.shapeRef ? shapes.get(param.shapeRef) : undefined);
      if (def.literal !== undefined) {
        if (isSecret(param.shape, shapes) || shape?.tracking === "secret") {
          report("WASMS-L011", "literal default for a secret Shape; use an expression ($secrets…)", { id, path: `${path}/literal` });
        } else if (shape) {
          const wrong = shapeMismatches(graph, shape, def.literal)[0];
          if (wrong) report("WASMS-L022", `default of '${param.name}' does not fit its Shape${wrong.path ? ` at ${wrong.path}` : ""}: ${wrong.reason}`, { id, path: `${path}/literal` });
        }
      }
      // A default is used without an Observation, so it has no Variables.
      if (typeof def.expression === "string") checkVars(def.expression, new Set(), id, `${path}/expression`, report);
      for (const [name, arg] of Object.entries(def.computed?.args ?? {})) {
        const expression = argumentExpression(arg);
        if (expression !== undefined) checkVars(expression, new Set(), id, `${path}/computed/args/${name}/expression`, report);
      }
    });
  }
  if (info?.sendable && !outbound && !observations.some((o) => WORKED.has(o.disposition ?? ""))) {
    const open = [...params.values()].filter((p) => (p.presence === "required" || p.in === "path") && !p.default).map((p) => p.name);
    if (open.length) {
      report("WASMS-L209", `Interaction '${interaction.name}' has no Observation that got through, and ${open.length === 1 ? "its required parameter" : "its required parameters"} ${open.join(", ")} ${open.length === 1 ? "has" : "have"} no default, so no working request can be built`, { id, path: "/representation" });
    }
  }
  observations.forEach((o, oi) => {
    const base = `/observations/${oi}`;
    if (!o.disposition) report("WASMS-L106", `Observation ${o.id} has no disposition`, { id, path: base });
    if (o.disposition === "denied") {
      const hasSig = !!o.response?.signature?.length || !!iface?.defaultSignatures?.denied?.length;
      if (!hasSig) report("WASMS-L202", `denied Observation ${o.id} has no response signature and the Interface has no default denied signature`, { id, path: `${base}/response` });
    }
    if (o.disposition === "unauthenticated") {
      const state = graph.get(o.stateRef) as State | undefined;
      const scheme = state?.authSchemeRef ? (graph.get(state.authSchemeRef) as AuthScheme | undefined) : undefined;
      const schemes = scheme ? [scheme] : graph.authSchemes;
      const hasSig =
        !!o.response?.signature?.length ||
        !!iface?.defaultSignatures?.unauthenticated?.length ||
        !!state?.session?.loggedOutSignature?.length ||
        schemes.some((a) => a.unauthenticatedSignature?.length);
      if (!hasSig) {
        report("WASMS-L202", `unauthenticated Observation ${o.id} has no response signature, and neither the Interface nor an Auth Scheme defines one`, { id, path: `${base}/response` });
      }
    }
    (o.outcomes ?? []).forEach((outcome, xi) => {
      const sent = outcome.outboundRef ? (graph.get(outcome.outboundRef) as Interaction | undefined) : undefined;
      if (sent && !isOutbound(sent)) report("WASMS-L023", `outboundRef names '${sent.name}', which is not outbound`, { id, path: `${base}/outcomes/${xi}/outboundRef` });
    });
    const declared = new Set((o.variables ?? []).map((v) => v.name));
    (o.inputs ?? []).forEach((input, ii) => lintInput(input, `${base}/inputs/${ii}`, id, params, declared, shapes, report));
    for (const [vi, v] of (o.variables ?? []).entries()) {
      if (v.expression) checkVars(v.expression, declared, id, `${base}/variables/${vi}/expression`, report);
    }
  });
}

/** Draft arguments may fail their schema; only inspect expressions that are actually strings. */
function argumentExpression(arg: unknown): string | undefined {
  if (arg === null || typeof arg !== "object" || Array.isArray(arg)) return undefined;
  const expression = (arg as { expression?: unknown }).expression;
  return typeof expression === "string" ? expression : undefined;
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
  let paramShape: Shape | undefined;
  if (input.parameter && params) {
    const param = params.get(input.parameter);
    paramShape = param?.shape;
    if (!param) report("WASMS-L007", `no parameter named '${input.parameter}'`, { id, path: `${path}/parameter` });
    else if (input.shapeRef && param.shapeRef && input.shapeRef !== param.shapeRef) {
      report("WASMS-L008", `Input Shape ${input.shapeRef} differs from parameter Shape ${param.shapeRef}`, { id, path: `${path}/shapeRef` });
    } else shapeRef = shapeRef ?? param.shapeRef;
  }
  if (input.variable && !declared.has(input.variable)) report("WASMS-L009", `Variable '${input.variable}' is not declared`, { id, path: `${path}/variable` });
  if (input.expression) checkVars(input.expression, declared, id, `${path}/expression`, report);
  for (const [name, arg] of Object.entries(input.computed?.args ?? {})) {
    const expression = argumentExpression(arg);
    if (expression !== undefined) checkVars(expression, declared, id, `${path}/computed/args/${name}/expression`, report);
  }
  const secret = isSecret(input.shape, shapes) || isSecret(paramShape, shapes) || (!!shapeRef && shapes.get(shapeRef)?.tracking === "secret");
  if (input.literal !== undefined && secret) {
    report("WASMS-L011", "literal recorded for a secret Shape; use an expression ($secrets…) or an external source", { id, path: `${path}/literal` });
  }
}

function isSecret(shape: Shape | undefined, shapes: Map<string, ShapeDocument>): boolean {
  if (!shape) return false;
  if (shape.tracking === "secret") return true;
  const ref = (shape as { shapeRef?: string }).shapeRef;
  return !!ref && shapes.get(ref)?.tracking === "secret";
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

function lintState(graph: Graph, state: State, shapes: Map<string, ShapeDocument>, report: Report) {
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
  const scheme = state.authSchemeRef ? (graph.get(state.authSchemeRef) as AuthScheme | undefined) : undefined;
  const identifiers = new Set((scheme?.sessionIdentifiers ?? []).map((s) => s.name.toLowerCase()));
  (state.request?.inputs ?? []).forEach((input, i) => {
    const path = `/request/inputs/${i}`;
    if (input.literal !== undefined) {
      const name = (input.name ?? input.parameter ?? "").toLowerCase();
      // Only the last segment of a path-like name counts: wsse:UsernameToken/wsse:Username is a username.
      const leaf = name.split(/[/:.]/).at(-1) ?? name;
      const credential = isSecret(input.shape, shapes) || (!!input.shapeRef && shapes.get(input.shapeRef)?.tracking === "secret") || identifiers.has(name) || CREDENTIAL_NAME.test(leaf);
      if (credential) {
        report("WASMS-L011", `literal credential '${input.name ?? input.parameter ?? ""}' in a State; use $session, $secrets or an external source`, { id, path: `${path}/literal` });
      }
    }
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

const COMPUTATION_ROOTS = new Set(["inputs", "steps", "workflows", "secrets"]);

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
    const sends = step.interactionRef ? (graph.get(step.interactionRef) as Interaction | undefined) : undefined;
    if (sends && isOutbound(sends)) report("WASMS-L211", `step '${step.stepId}' names '${sends.name}', which the Application sends and no tool can`, { id, path: `${path}/interactionRef` });
    if (step.observationRef && step.interactionRef) {
      const owner = graph.observation(step.observationRef);
      if (owner && owner.interaction.id !== step.interactionRef) {
        report("WASMS-L015", `Observation ${step.observationRef} belongs to ${owner.interaction.id}, not ${step.interactionRef}`, { id, path: `${path}/observationRef` });
      }
    }
  }
  // Outputs each step makes available: its own outputs plus its Observation's, or a computation's `value`.
  const stepOutputs = new Map<string, Set<string>>();
  for (const [step] of all) {
    const names = new Set(Object.keys(step.outputs ?? {}));
    if (step.computed) names.add("value");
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
  const checkCriteria = (criteria: Criterion[] | undefined, path: string) => {
    (criteria ?? []).forEach((c, ci) => {
      for (const e of criterionRefs(c)) {
        if (e.root !== "steps") continue;
        const [stepId, kind, name] = e.path;
        const outputs = stepId ? stepOutputs.get(stepId) : undefined;
        if (!outputs) report("WASMS-L016", `no step '${stepId ?? ""}'`, { id, path: `${path}/${ci}` });
        else if (kind === "outputs" && name && !outputs.has(name)) report("WASMS-L016", `step '${stepId}' has no output '${name}'`, { id, path: `${path}/${ci}` });
      }
    });
  };
  // A computation has no exchange and no State to read from.
  const checkComputation = (refs: () => Array<{ root: string; path: string[] }>, path: string) => {
    let parsed: Array<{ root: string; path: string[] }>;
    try {
      parsed = refs();
    } catch {
      return; // L010, L018
    }
    for (const e of parsed) if (!COMPUTATION_ROOTS.has(e.root)) report("WASMS-L020", `$${[e.root, ...e.path].join(".")} has no value in a computation step`, { id, path });
  };
  for (const [step, path] of all) {
    for (const [name, arg] of Object.entries(step.computed?.args ?? {})) {
      const expression = argumentExpression(arg);
      if (expression === undefined) continue;
      checkSteps(expression, `${path}/computed/args/${name}/expression`);
      checkComputation(() => expressionsIn(expression), `${path}/computed/args/${name}/expression`);
    }
    if (step.computed)
      for (const [ai, a] of [...(step.onSuccess ?? []), ...(step.onFailure ?? [])].entries())
        for (const [ci, c] of (a.criteria ?? []).entries()) checkComputation(() => [...criterionRefs(c), ...exchangeRefs(c)], `${path}/actions/${ai}/criteria/${ci}`);
    (step.bindings ?? []).forEach((bd, bi) => {
      if (bd.expression) checkSteps(bd.expression, `${path}/bindings/${bi}/expression`);
      for (const [name, arg] of Object.entries(bd.computed?.args ?? {})) {
        const expression = argumentExpression(arg);
        if (expression !== undefined) checkSteps(expression, `${path}/bindings/${bi}/computed/args/${name}/expression`);
      }
    });
    for (const [k, v] of Object.entries(step.outputs ?? {})) checkSteps(v, `${path}/outputs/${k}`);
    checkCriteria(step.successCriteria, `${path}/successCriteria`);
    for (const [ai, a] of [...(step.onSuccess ?? []), ...(step.onFailure ?? [])].entries()) checkCriteria(a.criteria, `${path}/actions/${ai}/criteria`);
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
