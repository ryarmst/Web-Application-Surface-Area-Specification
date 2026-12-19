import {
  evaluateCriteria,
  inferPathTemplate,
  scopeFromExchange,
  type Criterion,
  type Disposition,
  type Graph,
  type HarEntry,
  type Interaction,
  type Interface,
  type TargetScope,
} from "@wasms/core";
import { manualProvenance, newDocument, newObservation, parseUrl, type Doc } from "../model/edit";
import { nameOf } from "../model/describe";
import type { ParsedRequest, ParsedResponse } from "./parse";

const HTTP_PROTOCOLS = new Set(["rest", "document"]);

export interface CaptureMatch {
  targetScope?: TargetScope;
  /** Path relative to the Target Scope's base URL. */
  path: string;
  /** Interfaces on the Target Scope that speak HTTP. */
  interfaces: Interface[];
  interaction?: Interaction;
  /** Values of the matched Interaction's path parameters. */
  pathValues: Record<string, string>;
}

function compileTemplate(template: string): { regex: RegExp; names: string[]; literals: number } {
  const names: string[] = [];
  let literals = 0;
  const source = template
    .split("/")
    .map((segment) =>
      segment.replace(/\{([^}]+)\}|([^{]+)/g, (_, name: string | undefined, text: string | undefined) => {
        if (name) {
          names.push(name);
          return "([^/]+)";
        }
        literals += text!.length;
        return text!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      }),
    )
    .join("/");
  return { regex: new RegExp(`^${source}/?$`), names, literals };
}

const safeRegex = (pattern: string) => {
  try {
    return new RegExp(pattern);
  } catch {
    return undefined;
  }
};

/**
 * Finds where a captured request belongs (plan 6, item 1): the Target Scope whose
 * urlRegex matches, then the Interaction whose method and path template match.
 * When several templates match, the one with the most literal text wins
 * (`/orders/mine` over `/orders/{orderId}`).
 */
export function matchCapture(graph: Graph, request: Pick<ParsedRequest, "method" | "url">): CaptureMatch {
  const url = new URL(request.url);
  const scopes = graph.all("targetScope") as TargetScope[];
  const matching = scopes.filter((s) => (s.urlRegex ? safeRegex(s.urlRegex)?.test(request.url) : false) || (s.baseUrl ? request.url.startsWith(s.baseUrl) : false));
  const targetScope = matching.sort((a, b) => (b.baseUrl?.length ?? 0) - (a.baseUrl?.length ?? 0))[0];
  let path = url.pathname;
  // An imported Target Scope's baseUrl is not guaranteed to parse.
  const basePath = parseUrl(targetScope?.baseUrl)?.pathname.replace(/\/$/, "") ?? "";
  if (basePath && path.startsWith(basePath)) path = path.slice(basePath.length) || "/";
  const interfaces = targetScope ? graph.interfaces.filter((i) => i.targetScopeRef === targetScope.id && HTTP_PROTOCOLS.has(i.protocol)) : [];
  let best: { interaction: Interaction; values: Record<string, string>; literals: number } | undefined;
  for (const iface of interfaces) {
    for (const interaction of graph.interactionsOf(iface.id)) {
      const rep = interaction.representation as unknown as { method?: string; path?: string };
      if (!rep.path || (rep.method ?? "GET").toUpperCase() !== request.method.toUpperCase()) continue;
      const { regex, names, literals } = compileTemplate(rep.path);
      const m = regex.exec(path);
      if (!m) continue;
      if (best && best.literals >= literals) continue;
      const values: Record<string, string> = {};
      names.forEach((n, i) => (values[n] = decodeURIComponent(m[i + 1]!)));
      best = { interaction, values, literals };
    }
  }
  return { targetScope, path, interfaces, interaction: best?.interaction, pathValues: best?.values ?? {} };
}

const header = (req: ParsedRequest | ParsedResponse, name: string) => req.headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;

function jsonBody(req: ParsedRequest): Record<string, unknown> | undefined {
  if (!req.body || !/json/i.test(header(req, "content-type") ?? "")) return undefined;
  try {
    const v = JSON.parse(req.body) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** An inline Shape guessed from one value. */
export function shapeFor(value: unknown): Doc {
  if (typeof value === "boolean") return { kind: "boolean" };
  if (typeof value === "number") return { kind: Number.isInteger(value) ? "integer" : "number" };
  if (value === null) return { kind: "null" };
  if (Array.isArray(value)) return { kind: "json-array", items: { shape: value.length ? shapeFor(value[0]) : { kind: "opaque" } } };
  if (typeof value === "object") return { kind: "json-object", properties: Object.entries(value as Record<string, unknown>).map(([key, v]) => ({ key, shape: shapeFor(v) })) };
  const s = String(value);
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return { kind: "uuid" };
  if (/^-?\d+$/.test(s) && s.length < 16) return { kind: "integer" };
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return { kind: "datetime" };
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)) return { kind: "string", format: "email" };
  return { kind: "string" };
}

const SESSION_HEADERS = new Set(["host", "cookie", "authorization", "content-length", "connection", "accept-encoding", "user-agent", "accept", "accept-language", "origin", "referer", "content-type", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest", "sec-ch-ua", "sec-ch-ua-mobile", "sec-ch-ua-platform", "priority", "te", "upgrade-insecure-requests", "cache-control", "pragma", "if-none-match", "if-modified-since", "x-requested-with"]);

/** Safety from the method; a person should review it. */
export const safetyFor = (method: string) => (["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase()) ? "safe" : method.toUpperCase() === "DELETE" ? "destructive" : "state-changing");

/**
 * A new Interaction for a request no Interaction matches: its path template
 * (from `inferPathTemplate`), and parameters with inline Shapes for the path,
 * query string, non-standard headers and top-level JSON body members.
 */
export function scaffoldInteraction(graph: Graph, interfaceId: string, request: ParsedRequest, path: string, evidence?: string): Doc {
  const iface = graph.get(interfaceId) as Interface;
  const url = new URL(request.url);
  const { template, parameters: segments } = inferPathTemplate(path);
  const parameters: Doc[] = [];
  for (const s of segments) parameters.push({ name: s.name, in: "path", presence: "required", shape: shapeFor(s.value) });
  for (const name of new Set(url.searchParams.keys())) parameters.push({ name, in: "query", shape: shapeFor(url.searchParams.get(name)) });
  for (const h of request.headers) if (!SESSION_HEADERS.has(h.name.toLowerCase()) && !h.name.toLowerCase().startsWith("x-forwarded")) parameters.push({ name: h.name, in: "header", shape: shapeFor(h.value) });
  const body = jsonBody(request);
  if (body) for (const [key, value] of Object.entries(body)) parameters.push({ name: key, in: "body", bodyPath: `/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`, shape: shapeFor(value) });
  else if (request.body && /x-www-form-urlencoded/i.test(header(request, "content-type") ?? "")) {
    for (const name of new Set(new URLSearchParams(request.body).keys())) parameters.push({ name, in: "body", bodyPath: name, shape: shapeFor(new URLSearchParams(request.body).get(name)) });
  }
  const contentType = header(request, "content-type")?.split(";")[0]?.trim();
  return newDocument(graph, "interaction", {
    interfaceRef: interfaceId,
    name: `${request.method} ${template}`,
    protocol: iface.protocol,
    representation: { method: request.method, path: template, ...(parameters.length ? { parameters } : {}), ...(contentType && request.body ? { requestContentType: contentType } : {}) },
    safety: safetyFor(request.method),
    reviewStatus: "unreviewed",
    provenance: { origin: "observed", verified: false, confidence: 0.8, source: "wasms-explorer capture", ...(evidence ? { evidence: [evidence] } : {}) },
  });
}

/** Status code fallbacks for a disposition when no signature decides it. */
export function dispositionForStatus(status: number): Disposition {
  if (status === 401) return "unauthenticated";
  if (status === 403) return "denied";
  if (status === 404) return "not-found";
  if (status === 429) return "rate-limited";
  if (status === 400 || status === 422) return "invalid";
  if (status >= 300 && status < 400) return "redirected";
  if (status >= 500) return "error";
  return "allowed";
}

/**
 * The disposition of a captured response: the first of the Interface's default
 * signatures (and its Auth Schemes' unauthenticated signatures) that holds,
 * otherwise a guess from the status code.
 */
export function classify(graph: Graph, interfaceId: string | undefined, entry: HarEntry): { disposition: Disposition; reason: string } {
  const status = entry.response?.status;
  if (status === undefined) return { disposition: "other", reason: "no response" };
  const scope = scopeFromExchange(entry);
  const iface = interfaceId ? (graph.get(interfaceId) as Interface | undefined) : undefined;
  const signatures: Array<[string, Criterion[], string]> = Object.entries((iface?.defaultSignatures ?? {}) as Record<string, Criterion[]>).map(([d, c]) => [d, c, `${iface!.name} default signature`]);
  for (const ref of iface?.authSchemeRefs ?? []) {
    const scheme = graph.get(ref) as { unauthenticatedSignature?: Criterion[]; name: string } | undefined;
    if (scheme?.unauthenticatedSignature?.length) signatures.push(["unauthenticated", scheme.unauthenticatedSignature, `${scheme.name} unauthenticated signature`]);
  }
  for (const [disposition, criteria, source] of signatures) {
    try {
      if (evaluateCriteria(criteria, scope).matched) return { disposition: disposition as Disposition, reason: `matches the ${source}` };
    } catch {
      // A syntax error in a stored signature is reported by the validator.
    }
  }
  return { disposition: dispositionForStatus(status), reason: `from status ${status}` };
}

/** A response signature proposed from a captured response: its status and, when present, content type. */
export function proposeSignature(response: ParsedResponse): Criterion[] {
  const out: Criterion[] = [{ condition: `$statusCode == ${response.status}` }];
  const type = header(response, "content-type")?.split(";")[0]?.trim();
  if (type) out.push({ type: "regex", context: "$response.header.content-type", condition: `^${type.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}` });
  return out;
}

/**
 * An Observation of a captured request on an Interaction: Inputs for the
 * Interaction's parameters that the request carried, the response status and a
 * proposed signature, and the captured exchange as evidence.
 */
export function observationFrom(
  graph: Graph,
  interaction: Doc,
  request: ParsedRequest,
  path: string,
  options: { stateRef: string; disposition?: Disposition; response?: ParsedResponse; evidence?: string },
): Doc {
  const rep = (interaction.representation as Doc | undefined) ?? {};
  const params = (rep.parameters as Doc[] | undefined) ?? [];
  const url = new URL(request.url);
  const template = String(rep.path ?? "");
  const { regex, names } = compileTemplate(template);
  const m = regex.exec(path);
  const pathValues: Record<string, string> = {};
  names.forEach((n, i) => m && (pathValues[n] = decodeURIComponent(m[i + 1]!)));
  const body = jsonBody(request);
  const form = request.body && /x-www-form-urlencoded/i.test(header(request, "content-type") ?? "") ? new URLSearchParams(request.body) : undefined;
  const inputs: Doc[] = [];
  for (const p of params) {
    const name = String(p.name);
    let value: unknown;
    if (p.in === "path") value = pathValues[name];
    else if (p.in === "query") value = url.searchParams.get(name) ?? undefined;
    else if (p.in === "header") value = header(request, name);
    else if (p.in === "cookie") value = request.headers.find((h) => h.name.toLowerCase() === "cookie")?.value.split(";").map((c) => c.trim().split("=")).find(([k]) => k === name)?.[1];
    else if (p.in === "body") {
      const pointer = String(p.bodyPath ?? "");
      if (body && pointer.startsWith("/")) value = pointer.slice(1).split("/").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined), body);
      else if (form) value = form.get(pointer || name) ?? undefined;
    }
    if (value !== undefined && value !== null) inputs.push({ parameter: name, literal: value });
  }
  const response: Doc | undefined = options.response
    ? { status: options.response.status, ...(header(options.response, "content-type") ? { contentType: header(options.response, "content-type")!.split(";")[0]!.trim() } : {}), signature: proposeSignature(options.response) }
    : undefined;
  return newObservation({
    name: nameOf(graph, options.stateRef),
    stateRef: options.stateRef,
    ...(inputs.length ? { inputs } : {}),
    ...(response ? { response } : {}),
    ...(options.disposition ? { disposition: options.disposition } : {}),
    ...(options.evidence ? { evidence: [{ ref: options.evidence, role: "first" }] } : {}),
    provenance: { ...manualProvenance(), origin: "observed", source: "wasms-explorer capture", ...(options.evidence ? { evidence: [options.evidence] } : {}) },
  });
}
