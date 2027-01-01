// Matching captured HTTP traffic to a model. Shared by the explorer's quick
// capture and the HAR and Burp importers (@wasms/import), so both scaffold
// Interactions, guess Shapes, read Inputs and classify responses the same way.
import { evaluateCriteria } from "./criteria.js";
import { scopeFromExchange } from "./evidence.js";
import type { Graph } from "./graph.js";
import { inferPathTemplate, isCompleteDiscriminator, normalizeContentType, safeDecode } from "./signature.js";
import type { Criterion, Discriminator, Disposition, HarEntry, HarHeader, HttpParameter, Input, Interaction, Interface, JsonValue, Safety, Shape } from "./types.js";

/** The parts of a request that matching and scaffolding read. */
export interface CapturedRequest {
  method: string;
  url: string;
  headers: HarHeader[];
  body?: string;
}

/** The request of a HAR entry. Some exports give the type of the body beside it only. */
export const capturedRequest = (entry: HarEntry): CapturedRequest => ({
  method: entry.request.method.toUpperCase(),
  url: entry.request.url,
  headers: [...(entry.request.headers ?? []), ...(entry.request.postData?.mimeType && !headerValue(entry.request.headers, "content-type") ? [{ name: "Content-Type", value: entry.request.postData.mimeType }] : [])],
  ...(entry.request.postData?.text !== undefined ? { body: entry.request.postData.text } : {}),
});

export const headerValue = (headers: HarHeader[] | undefined, name: string): string | undefined => headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;

/** A regular expression for a path template, its parameter names, and how much literal text it has. */
export function compilePathTemplate(template: string): { regex: RegExp; names: string[]; literals: number } {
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

/** The parameter values when a concrete path fits a template, else undefined. */
export function matchPathTemplate(template: string, path: string): { values: Record<string, string>; literals: number } | undefined {
  const { regex, names, literals } = compilePathTemplate(template);
  const m = regex.exec(path);
  if (!m) return undefined;
  const values: Record<string, string> = {};
  names.forEach((n, i) => (values[n] = safeDecode(m[i + 1]!)));
  return { values, literals };
}

/**
 * The Interaction on the given Interfaces whose method and path template fit a
 * request. When several templates fit, the one with the most literal text wins
 * (`/orders/mine` over `/orders/{orderId}`), and then one with a discriminator over one without. A draft whose
 * discriminator is not filled in yet comes last.
 */
export function findInteraction(
  graph: Graph,
  interfaces: Interface[],
  method: string,
  path: string,
  accept: (interaction: Interaction) => boolean = () => true,
): { interaction: Interaction; values: Record<string, string> } | undefined {
  let best: { interaction: Interaction; values: Record<string, string>; literals: number } | undefined;
  for (const iface of interfaces) {
    for (const interaction of graph.interactionsOf(iface.id)) {
      const rep = interaction.representation as unknown as { method?: string; path?: string; discriminator?: unknown };
      if (!rep.path || (rep.method ?? "GET").toUpperCase() !== method.toUpperCase() || !accept(interaction)) continue;
      const m = matchPathTemplate(rep.path, path);
      if (!m) continue;
      const literals = m.literals + (!rep.discriminator ? 0 : isCompleteDiscriminator(rep.discriminator) ? 0.5 : -0.5);
      if (best && best.literals >= literals) continue;
      best = { interaction, values: m.values, literals };
    }
  }
  return best && { interaction: best.interaction, values: best.values };
}

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** The JSON object or array a base64 string encodes, if it encodes one. */
function base64Json(s: string): unknown {
  if (s.length < 4 || !BASE64.test(s)) return undefined;
  try {
    const bytes = Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
    return value && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** An inline Shape guessed from one value. */
export function inferShape(value: unknown): Shape {
  if (typeof value === "boolean") return { kind: "boolean" };
  if (typeof value === "number") return { kind: Number.isInteger(value) ? "integer" : "number" };
  if (value === null) return { kind: "null" };
  if (Array.isArray(value)) return { kind: "json-array", items: { shape: value.length ? inferShape(value[0]) : { kind: "opaque" } } };
  if (typeof value === "object") return { kind: "json-object", properties: Object.entries(value as Record<string, unknown>).map(([key, v]) => ({ key, shape: inferShape(v) })) };
  const s = String(value);
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return { kind: "uuid" };
  if (/^-?\d+$/.test(s) && s.length < 16) return { kind: "integer" };
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return { kind: "datetime" };
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)) return { kind: "string", format: "email" };
  const decoded = base64Json(s);
  if (decoded !== undefined) return { ...inferShape(decoded), encodings: ["base64"] };
  return { kind: "string" };
}

/** Headers browsers and HTTP clients send on their own; they are not Interaction parameters. */
export const AMBIENT_HEADERS = new Set([
  "host", "cookie", "authorization", "content-length", "connection", "accept-encoding", "user-agent", "accept", "accept-language", "origin", "referer",
  "content-type", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest", "sec-fetch-user", "sec-ch-ua", "sec-ch-ua-mobile", "sec-ch-ua-platform", "priority", "te",
  "upgrade-insecure-requests", "cache-control", "pragma", "if-none-match", "if-modified-since", "x-requested-with", "dnt", "sec-gpc",
]);

/** Safety from the method; a person should review it. */
export const safetyForMethod = (method: string): Safety =>
  ["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase()) ? "safe" : method.toUpperCase() === "DELETE" ? "destructive" : "state-changing";

function jsonBody(request: CapturedRequest): Record<string, unknown> | undefined {
  if (!request.body || !/json/i.test(headerValue(request.headers, "content-type") ?? "")) return undefined;
  try {
    const v = JSON.parse(request.body) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const formBody = (request: CapturedRequest) =>
  request.body && /x-www-form-urlencoded/i.test(headerValue(request.headers, "content-type") ?? "") ? new URLSearchParams(request.body) : undefined;

interface MultipartPart {
  name: string;
  filename?: string;
  contentType?: string;
  value: string;
}

const OVERRIDE_HEADERS = ["X-HTTP-Method-Override", "X-HTTP-Method", "X-Method-Override"];
const OVERRIDDEN = /^(PUT|PATCH|DELETE)$/i;

/** The value a request carries where a discriminator looks for it. */
export function discriminatorValue(request: CapturedRequest, d: Pick<Discriminator, "in" | "nameOrPath">): string | undefined {
  const bodyPath = d.in === "body" && !d.nameOrPath.startsWith("/") && jsonBody(request) ? pointerFor(d.nameOrPath) : d.nameOrPath;
  const value = requestInputs([{ name: d.nameOrPath, in: d.in, bodyPath }], "", request, "")[0]?.literal;
  return value === undefined || typeof value === "object" ? undefined : String(value);
}

/** Whether a request carries what a discriminator names. The names of HTTP methods may differ in case. */
export function carriesDiscriminator(request: CapturedRequest, d: Partial<Discriminator>): boolean {
  if (!isCompleteDiscriminator(d)) return false;
  const value = discriminatorValue(request, d);
  return value === d.value || (OVERRIDDEN.test(d.value) && value?.toLowerCase() === d.value.toLowerCase());
}

/** The method of a JSON-RPC 2.0 call, as a discriminator: every call goes to the same address. */
export function jsonRpcMethod(request: CapturedRequest): Discriminator | undefined {
  const body = request.method.toUpperCase() === "POST" ? jsonBody(request) : undefined;
  return body?.jsonrpc === "2.0" && typeof body.method === "string" && body.method ? { in: "body", nameOrPath: "/method", value: body.method } : undefined;
}

/**
 * The method a POST asks the server to use in its place, as a discriminator. HTML forms can only send
 * GET and POST, so frameworks such as Rails and Laravel read the field `_method`, and others a header.
 */
export function methodOverride(request: CapturedRequest): Discriminator | undefined {
  if (request.method.toUpperCase() !== "POST") return undefined;
  const places: Array<Pick<Discriminator, "in" | "nameOrPath">> = [{ in: "body", nameOrPath: "_method" }, { in: "query", nameOrPath: "_method" }, ...OVERRIDE_HEADERS.map((h) => ({ in: "header" as const, nameOrPath: h }))];
  for (const place of places) {
    const value = discriminatorValue(request, place);
    if (value && OVERRIDDEN.test(value)) return { ...place, value };
  }
  return undefined;
}

/** The named parts of a multipart/form-data body. File contents are kept as text, as HAR records them. */
export function multipartParts(request: CapturedRequest): MultipartPart[] | undefined {
  const type = headerValue(request.headers, "content-type") ?? "";
  const boundary = /^multipart\/form-data\b.*?\bboundary="?([^";]+)"?/i.exec(type)?.[1];
  if (!boundary || !request.body) return undefined;
  const parts: MultipartPart[] = [];
  for (const chunk of request.body.split(`--${boundary}`).slice(1)) {
    if (chunk.startsWith("--")) break;
    const text = chunk.replace(/^\r?\n/, "");
    const end = text.search(/\r?\n\r?\n/);
    if (end < 0) continue;
    const head = text.slice(0, end);
    const value = text.slice(end).replace(/^\r?\n\r?\n/, "").replace(/\r?\n$/, "");
    const disposition = /^content-disposition:(.*)$/im.exec(head)?.[1] ?? "";
    const name = /\bname="([^"]*)"/i.exec(disposition)?.[1];
    if (!name) continue;
    const filename = /\bfilename="([^"]*)"/i.exec(disposition)?.[1];
    const contentType = normalizeContentType(/^content-type:(.*)$/im.exec(head)?.[1]);
    parts.push({ name, value, ...(filename !== undefined ? { filename } : {}), ...(contentType ? { contentType } : {}) });
  }
  return parts;
}

const pointerFor = (key: string) => `/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;

const repeated = (params: URLSearchParams, name: string) => (params.getAll(name).length > 1 ? { repeatable: true } : {});
/** All values of a parameter that is sent more than once, or else the one. */
const valueOf = (params: URLSearchParams, name: string, repeatable: boolean | undefined) => {
  const all = params.getAll(name);
  return repeatable && all.length > 1 ? all : all[0];
};

/**
 * The path template (from `inferPathTemplate`) and parameters of a request, with
 * inline Shapes, for the path, query string, non-standard headers and top-level
 * JSON or form body members. `path` is relative to the Target Scope's base URL.
 * `words` are the indexes of its segments that are values although they look like words.
 */
export function requestParameters(
  request: CapturedRequest,
  path: string,
  options: { ignoreHeaders?: Iterable<string>; words?: Iterable<number> } = {},
): { template: string; parameters: HttpParameter[]; requestContentType?: string } {
  const url = new URL(request.url);
  const ignored = new Set([...(options.ignoreHeaders ?? [])].map((h) => h.toLowerCase()));
  const { template, parameters: segments } = inferPathTemplate(path, options.words);
  const parameters: HttpParameter[] = [];
  for (const s of segments) parameters.push({ name: s.name, in: "path", presence: "required", shape: inferShape(s.value) });
  for (const name of new Set(url.searchParams.keys())) parameters.push({ name, in: "query", ...repeated(url.searchParams, name), shape: inferShape(url.searchParams.get(name)) });
  for (const h of request.headers) {
    const lower = h.name.toLowerCase();
    if (AMBIENT_HEADERS.has(lower) || lower.startsWith("x-forwarded") || lower.startsWith(":") || ignored.has(lower)) continue;
    if (parameters.some((p) => p.in === "header" && p.name.toLowerCase() === lower)) continue;
    parameters.push({ name: h.name, in: "header", shape: inferShape(h.value) });
  }
  const body = jsonBody(request);
  const form = formBody(request);
  if (body) for (const [key, value] of Object.entries(body)) parameters.push({ name: key, in: "body", bodyPath: pointerFor(key), shape: inferShape(value) });
  else if (form) for (const name of new Set(form.keys())) parameters.push({ name, in: "body", bodyPath: name, ...repeated(form, name), shape: inferShape(form.get(name)) });
  else
    for (const part of multipartParts(request) ?? []) {
      if (parameters.some((p) => p.in === "body" && p.name === part.name)) continue;
      const shape: Shape = part.filename !== undefined ? { kind: "binary", ...(part.contentType ? { contentType: part.contentType } : {}) } : inferShape(part.value);
      parameters.push({ name: part.name, in: "body", bodyPath: part.name, shape });
    }
  // Body parameters need a media type; a header such as "json" that is not one still says which was meant.
  const contentType = normalizeContentType(headerValue(request.headers, "content-type")) ?? (body ? "application/json" : form ? "application/x-www-form-urlencoded" : undefined);
  return { template, parameters, ...(contentType && request.body ? { requestContentType: contentType } : {}) };
}

/** Inputs for the parameters a request carried, as literals. `path` is relative to the Target Scope's base URL. */
export function requestInputs(parameters: HttpParameter[], template: string, request: CapturedRequest, path: string): Input[] {
  const url = new URL(request.url);
  const pathValues = matchPathTemplate(template, path)?.values ?? {};
  const body = jsonBody(request);
  const form = formBody(request);
  const parts = body || form ? undefined : multipartParts(request);
  const cookies = (headerValue(request.headers, "cookie") ?? "").split(";").map((c) => c.trim()).filter(Boolean);
  const inputs: Input[] = [];
  for (const p of parameters) {
    const name = p.name;
    let value: unknown;
    if (p.in === "path") value = pathValues[name];
    else if (p.in === "query") value = valueOf(url.searchParams, name, p.repeatable);
    else if (p.in === "header") value = headerValue(request.headers, name);
    else if (p.in === "cookie") value = cookies.find((c) => c.slice(0, c.indexOf("=")) === name)?.slice(name.length + 1);
    else if (p.in === "body") {
      const pointer = p.bodyPath ?? "";
      if (body && pointer.startsWith("/"))
        value = pointer
          .slice(1)
          .split("/")
          .reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined), body);
      else if (form) value = valueOf(form, pointer || name, p.repeatable);
      else if (parts) value = parts.find((part) => part.name === (pointer || name) && part.filename === undefined)?.value;
    }
    if (value !== undefined) inputs.push({ parameter: name, literal: value as JsonValue });
  }
  return inputs;
}

/** Status code fallbacks for a disposition when no signature decides it. */
export function dispositionForStatus(status: number): Disposition {
  if (status === 401) return "unauthenticated";
  if (status === 403) return "denied";
  if (status === 404 || status === 410) return "not-found";
  if (status === 429) return "rate-limited";
  // The request itself is at fault: its form, method, type or size.
  if ([400, 405, 406, 411, 413, 414, 415, 416, 417, 422, 431].includes(status)) return "invalid";
  if (status >= 300 && status < 400) return "redirected";
  if (status >= 500) return "error";
  // A refusal for a reason that the status leaves open, such as 409 for the state that something is in.
  if (status >= 400) return "other";
  return "allowed";
}

/**
 * The disposition of a captured response: the first of the Interface's default
 * signatures (and its Auth Schemes' unauthenticated signatures) that holds,
 * otherwise a guess from the status code.
 */
export function classifyExchange(graph: Graph, interfaceId: string | undefined, entry: HarEntry): { disposition: Disposition; reason: string } {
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
  const said = iface && operationError(iface.protocol, entry);
  if (said) return said;
  return { disposition: dispositionForStatus(status), reason: `from status ${status}` };
}

/** Codes of GraphQL errors that common servers use, with what they say about the request. */
const GRAPHQL_CODES: Record<string, Disposition> = {
  FORBIDDEN: "denied",
  UNAUTHENTICATED: "unauthenticated",
  BAD_USER_INPUT: "invalid",
  GRAPHQL_PARSE_FAILED: "invalid",
  GRAPHQL_VALIDATION_FAILED: "invalid",
};

/** The body of the answer as text. */
export function responseText(entry: HarEntry): string {
  const { text = "", encoding } = entry.response?.content ?? {};
  if (encoding !== "base64") return text;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
  } catch {
    return "";
  }
}

/** The code of the first error in a GraphQL answer that has errors, and whether it has any data beside them. */
export function graphqlError(entry: HarEntry): { code?: string; data: boolean } | undefined {
  try {
    const body = JSON.parse(responseText(entry)) as { data?: unknown; errors?: Array<{ extensions?: { code?: unknown } }> } | null;
    if (!Array.isArray(body?.errors) || !body.errors.length) return undefined;
    const code = body.errors[0]?.extensions?.code;
    return { ...(typeof code === "string" ? { code } : {}), data: !!body.data && typeof body.data === "object" && Object.values(body.data).some((v) => v !== null) };
  } catch {
    return undefined;
  }
}

/** Whether a SOAP answer is a Fault. */
export const isSoapFault = (entry: HarEntry): boolean => /<(?:[\w.-]+:)?Body\b[^>]*>\s*<(?:[\w.-]+:)?Fault\b/.test(responseText(entry));

/** The fault codes that WS-Security defines for a token that is missing, wrong, expired or used before. */
const WSS_FAULTS = /^(FailedAuthentication|FailedCheck|InvalidSecurity|InvalidSecurityToken|MessageExpired|SecurityTokenUnavailable|UnsupportedSecurityToken)$/;

/** The code of a SOAP Fault without its prefix, the most specific one in SOAP 1.2. */
export function soapFaultCode(entry: HarEntry): string | undefined {
  if (!isSoapFault(entry)) return undefined;
  const fault = responseText(entry).replace(/^[\s\S]*?<(?:[\w.-]+:)?Fault\b/, "");
  const code = (within: string, element: string) => [...within.matchAll(new RegExp(`<(?:[\\w.-]+:)?${element}\\b[^>]*>\\s*(?:[\\w.-]+:)?([\\w.-]+)\\s*<`, "g"))].at(-1)?.[1];
  return code(fault, "faultcode") ?? code(/<(?:[\w.-]+:)?Code\b[\s\S]*?<\/(?:[\w.-]+:)?Code\s*>/.exec(fault)?.[0] ?? "", "Value");
}

/** GraphQL and SOAP can answer with an error under a status that says something else, or says less. */
function operationError(protocol: string, entry: HarEntry): { disposition: Disposition; reason: string } | undefined {
  const error = protocol === "graphql" ? graphqlError(entry) : undefined;
  if (error && !error.data) {
    const known = error.code !== undefined && Object.hasOwn(GRAPHQL_CODES, error.code) ? GRAPHQL_CODES[error.code] : undefined;
    // A status such as 401 says more than an error without a known code.
    if (known || (entry.response?.status ?? 0) < 400) return { disposition: known ?? "error", reason: `from the GraphQL error ${error.code ?? "without a code"}` };
  }
  // The rest came back, so this is no refusal, and not all that was asked for either.
  if (error?.data && (entry.response?.status ?? 0) < 400) return { disposition: "partial", reason: `from the GraphQL error ${error.code ?? "without a code"} beside data` };
  const fault = protocol === "soap" ? soapFaultCode(entry) : undefined;
  if (fault && WSS_FAULTS.test(fault)) return { disposition: "unauthenticated", reason: `from the SOAP Fault ${fault}` };
  if (protocol === "soap" && (entry.response?.status ?? 0) < 400 && isSoapFault(entry)) return { disposition: "error", reason: "from the SOAP Fault" };
  return undefined;
}

/** A response signature proposed from a captured response: its status and, when present, content type. */
export function proposeResponseSignature(status: number, contentType?: string): Criterion[] {
  const out: Criterion[] = [{ condition: `$statusCode == ${status}` }];
  const type = contentType?.split(";")[0]?.trim();
  if (type) out.push({ type: "regex", context: "$response.header.content-type", condition: `^${type.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}` });
  return out;
}
