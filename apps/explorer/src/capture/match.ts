// Quick capture: where a pasted request belongs in the model. The matching,
// scaffolding and classification live in @wasms/core (capture.ts), shared with
// the HAR and Burp importers; this module adapts them to the explorer's documents.
import {
  carriesDiscriminator,
  classifyExchange,
  findInteraction,
  inferShape,
  isCompleteDiscriminator,
  methodOverride,
  proposeResponseSignature,
  requestInputs,
  requestParameters,
  safetyForMethod,
  type Discriminator,
  type Disposition,
  type Graph,
  type HarEntry,
  type HttpParameter,
  type Interaction,
  type Interface,
  type TargetScope,
} from "@wasms/core";
import { manualProvenance, newDocument, newObservation, parseUrl, type Doc } from "../model/edit";
import { nameOf } from "../model/describe";
import type { ParsedRequest, ParsedResponse } from "./parse";

export { dispositionForStatus } from "@wasms/core";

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
export function matchCapture(graph: Graph, request: Pick<ParsedRequest, "method" | "url"> & Partial<ParsedRequest>): CaptureMatch {
  const url = new URL(request.url);
  const scopes = graph.all("targetScope") as TargetScope[];
  const matching = scopes.filter((s) => (s.urlRegex ? safeRegex(s.urlRegex)?.test(request.url) : false) || (s.baseUrl ? request.url.startsWith(s.baseUrl) : false));
  const targetScope = matching.sort((a, b) => (b.baseUrl?.length ?? 0) - (a.baseUrl?.length ?? 0))[0];
  let path = url.pathname;
  // An imported Target Scope's baseUrl is not guaranteed to parse.
  const basePath = parseUrl(targetScope?.baseUrl)?.pathname.replace(/\/$/, "") ?? "";
  if (basePath && path.startsWith(basePath)) path = path.slice(basePath.length) || "/";
  const interfaces = targetScope ? graph.interfaces.filter((i) => i.targetScopeRef === targetScope.id && HTTP_PROTOCOLS.has(i.protocol)) : [];
  const full = { ...request, headers: request.headers ?? [] };
  const override = methodOverride(full);
  const best = findInteraction(graph, interfaces, request.method, path, (i) => {
    const { discriminator: d } = i.representation as { discriminator?: Partial<Discriminator> };
    // As in the importer: a request that asks for another method is not the plain one at that address.
    // A draft's discriminator that is not filled in yet tells nothing apart.
    return isCompleteDiscriminator(d) ? carriesDiscriminator(full, d) : !override;
  });
  return { targetScope, path, interfaces, interaction: best?.interaction, pathValues: best?.values ?? {} };
}

/** An inline Shape guessed from one value. */
export const shapeFor = (value: unknown): Doc => inferShape(value) as unknown as Doc;

/** Safety from the method; a person should review it. */
export const safetyFor = safetyForMethod;

/**
 * A new Interaction for a request no Interaction matches: its path template
 * (from `inferPathTemplate`), and parameters with inline Shapes for the path,
 * query string, non-standard headers and top-level JSON body members.
 */
export function scaffoldInteraction(graph: Graph, interfaceId: string, request: ParsedRequest, path: string, evidence?: string): Doc {
  const iface = graph.get(interfaceId) as Interface;
  const { template, parameters, requestContentType } = requestParameters(request, path);
  const override = methodOverride(request);
  return newDocument(graph, "interaction", {
    interfaceRef: interfaceId,
    name: `${request.method} ${template}${override ? ` (${override.nameOrPath}=${override.value})` : ""}`,
    protocol: iface.protocol,
    representation: { method: request.method, path: template, ...(parameters.length ? { parameters } : {}), ...(requestContentType ? { requestContentType } : {}), ...(override ? { discriminator: override } : {}) },
    safety: safetyForMethod(override?.value ?? request.method),
    provenance: { origin: "observed", verified: false, confidence: 0.8, source: "wasms-explorer capture", ...(evidence ? { evidence: [evidence] } : {}) },
  });
}

/**
 * The disposition of a captured response: the first of the Interface's default
 * signatures (and its Auth Schemes' unauthenticated signatures) that holds,
 * otherwise a guess from the status code.
 */
export const classify = (graph: Graph, interfaceId: string | undefined, entry: HarEntry): { disposition: Disposition; reason: string } => classifyExchange(graph, interfaceId, entry);

const header = (res: ParsedResponse, name: string) => res.headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;

/** A response signature proposed from a captured response: its status and, when present, content type. */
export const proposeSignature = (response: ParsedResponse) => proposeResponseSignature(response.status, header(response, "content-type"));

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
  const inputs = requestInputs((rep.parameters as HttpParameter[] | undefined) ?? [], String(rep.path ?? ""), request, path);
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
