// Decisions about how traffic maps to a model that have no place of their own in it (ADR 0031). They are kept where the
// importers keep what they need again: in the extension `x-wasms-import` of a Target Scope or an Interaction. A path in
// them is below the Target Scope's base URL.
import { classifyExchange, discriminatorValue, matchPathTemplate, type CapturedRequest } from "./capture.js";
import { scopeFromExchange } from "./evidence.js";
import type { Graph } from "./graph.js";
import type { Criterion, Discriminator, Disposition, HarEntry, Interaction, Protocol, TargetScope } from "./types.js";
import { criteriaMatch } from "./verify.js";

export const IMPORT_EXTENSION = "x-wasms-import";

/** Requests by method and path. Without a method, any. A path is a template, and one that ends in `/*` covers everything below it. */
export interface RequestPattern {
  method?: string;
  path: string;
}

/** Requests that are not part of the application, such as telemetry. */
export interface SkipDecision extends RequestPattern {
  reason: string;
}

/** Requests that no protocol describes well. */
export interface NoFitDecision extends RequestPattern {
  closest: Protocol;
  reason: string;
}

/** Which part of a request says what operation it is, for an address that takes several. */
export interface OperationDecision extends RequestPattern, Pick<Discriminator, "in" | "nameOrPath"> {}

/** Segments of a path that are values, at this path and below it. `except` are words that are not, such as `new`. */
export interface TemplateDecision {
  path: string;
  except?: string[];
}

/** What a result of an Interaction means when all of `when` holds. */
export interface ResultDecision {
  when: Criterion[];
  means: Disposition;
}

export interface ScopeDecisions {
  skip?: SkipDecision[];
  noFit?: NoFitDecision[];
  operations?: OperationDecision[];
  templates?: TemplateDecision[];
}

const list = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
const extension = (doc: { extensions?: Record<string, unknown> } | undefined) => (doc?.extensions?.[IMPORT_EXTENSION] ?? {}) as Record<string, unknown>;

/** The mapping decisions on a Target Scope. */
export function scopeDecisions(scope: TargetScope | undefined): Required<ScopeDecisions> {
  const { skip, noFit, operations, templates } = extension(scope);
  return { skip: list(skip), noFit: list(noFit), operations: list(operations), templates: list(templates) };
}

/** What the results of an Interaction were decided to mean. */
export const resultDecisions = (interaction: Interaction | undefined): ResultDecision[] => list(extension(interaction).results);

export function matchesPattern(pattern: RequestPattern, method: string, path: string): boolean {
  if (pattern.method && pattern.method.toUpperCase() !== method.toUpperCase()) return false;
  const all = /^(.*)\/\*$/.exec(pattern.path);
  if (!all) return !!matchPathTemplate(pattern.path, path);
  const depth = all[1]!.split("/").length;
  const segments = path.split("/");
  return all[1] === "" || (segments.length >= depth && !!matchPathTemplate(all[1]!, segments.slice(0, depth).join("/")));
}

/** The operation that a request calls according to the decisions for its address, as a discriminator. */
export function decidedOperation(decisions: OperationDecision[], request: CapturedRequest, path: string): Discriminator | undefined {
  for (const d of decisions) {
    if (!matchesPattern(d, request.method, path)) continue;
    const value = discriminatorValue(request, d);
    if (value) return { in: d.in, nameOrPath: d.nameOrPath, value };
  }
  return undefined;
}

/** The segments of a path that were decided to be values, by index, with the names of their parameters. A parameter that the path has already is left out. */
export function decidedSegments(templates: TemplateDecision[], path: string): Map<number, string> {
  const found = new Map<number, string>();
  const segments = path.split("/");
  for (const { path: template, except = [] } of templates) {
    const names = template.split("/");
    if (names.length > segments.length) continue;
    const here = new Map<number, string>();
    const fits = names.every((t, i) => {
      const name = /^\{([^{}]+)\}$/.exec(t)?.[1];
      if (!name) return t === segments[i];
      if (!segments[i] || except.includes(segments[i]!)) return false;
      if (!/^\{[^{}]+\}$/.test(segments[i]!)) here.set(i, name);
      return true;
    });
    if (fits) for (const [i, name] of here) if (!found.has(i)) found.set(i, name);
  }
  return found;
}

/** What a recorded result means: as decided for its Interaction, or else as `classifyExchange` reads it. */
export function classifyResult(graph: Graph, interaction: Interaction, entry: HarEntry): { disposition: Disposition; reason: string; when?: Criterion[] } {
  const decisions = entry.response ? resultDecisions(interaction) : [];
  const scope = decisions.length ? scopeFromExchange(entry) : undefined;
  const decided = decisions.find((d) => criteriaMatch(d.when, scope!) === true);
  return decided ? { disposition: decided.means, reason: "as decided for the Interaction", when: decided.when } : classifyExchange(graph, interaction.interfaceRef, entry);
}
