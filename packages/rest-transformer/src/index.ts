// Builds a concrete HTTP request from a WASMS 0.6 `rest` or `document`
// Interaction, a State, and an Observation. It never sends traffic and never
// resolves secrets itself: callers pass resolved values in `scope`.
import {
  renderTemplate,
  type DocumentRepresentation,
  type ExpressionScope,
  type HttpParameter,
  type Input,
  type Interaction,
  type Observation,
  type Principal,
  type RestRepresentation,
  type State,
  type TargetScope,
  type Variable,
} from "@wasms/core";

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

type HttpLocation = "path" | "query" | "header" | "cookie" | "body";

export interface TransformDiagnostic {
  code:
    | "missing-base-url"
    | "invalid-base-url"
    | "missing-required-value"
    | "unresolved-expression"
    | "unresolved-variable"
    | "unresolved-shape-value"
    | "unresolved-role-relative"
    | "needs-computed-value"
    | "needs-generated-value"
    | "needs-external-value"
    | "fuzz-insertion-point"
    | "unknown-parameter"
    | "unsupported-protocol"
    | "unsupported-content-type";
  message: string;
  target?: string;
  source?: "target" | "state" | "observation" | "parameter";
}

export interface RawHttpRequest {
  method: string;
  url: string;
  protocol: string;
  headers: Array<{ name: string; value: string }>;
  body?: string;
  raw: string;
}

export interface TransformRequest {
  targetScope: TargetScope;
  interaction: Interaction;
  observation?: Observation;
  state?: State;
  /** Principals of the graph, for roleRelative values (Principal.owns). */
  principals?: Principal[];
  /** Values by parameter or Input name; override everything else. */
  values?: Record<string, JsonValue>;
  /** Values for expressions: { session: { accessToken }, secrets: { "acme/customer-a": "…" }, steps: … }. */
  scope?: ExpressionScope;
  /** Values by Shape id, used when an Input has no value source. */
  shapeValues?: Record<string, JsonValue>;
  /** HTTP version for the raw request line (default HTTP/1.1). */
  httpVersion?: string;
}

export interface TransformResult {
  request: RawHttpRequest;
  /** Values the caller must still supply; placeholders appear in the request. */
  unresolved: TransformDiagnostic[];
  diagnostics: TransformDiagnostic[];
}

interface EffectiveInput {
  input: Input;
  name: string;
  location: HttpLocation;
  bodyPath?: string;
  source: "state" | "observation" | "parameter";
  parameter?: HttpParameter;
}

const stringify = (value: JsonValue): string => (typeof value === "string" ? value : JSON.stringify(value));
const placeholder = (name: string) => `\${${name}}`;
const PLACEHOLDER = /\$\{[^}]+\}|\{\$[^}]+\}|§[^§]*§/g;

function encodePathValue(value: string) {
  // Keep placeholders readable in the path.
  const kept: string[] = [];
  const protectedValue = value.replace(PLACEHOLDER, (p) => {
    kept.push(p);
    return `WASMSPLACEHOLDER${kept.length - 1}Z`;
  });
  let encoded = encodeURIComponent(protectedValue);
  kept.forEach((p, i) => (encoded = encoded.replace(`WASMSPLACEHOLDER${i}Z`, p)));
  return encoded;
}

const restorePlaceholders = (value: string) =>
  value
    .replace(/(?:\$|%24)%7B(.+?)%7D/gi, (_t, name: string) => `\${${decodeURIComponent(name)}}`)
    .replace(/%7B(?:\$|%24)(.+?)%7D/gi, (_t, expr: string) => `{$${decodeURIComponent(expr)}}`)
    .replace(/%C2%A7([^%]*)%C2%A7/gi, (_t, name: string) => `§${decodeURIComponent(name)}§`);

function ownedValue(request: TransformRequest, input: Input, parameter?: HttpParameter): JsonValue | undefined {
  const rr = input.roleRelative!;
  const entityRef = rr.entityRef ?? input.entityRef ?? parameter?.entityRef;
  const shapeRef = rr.shapeRef ?? input.shapeRef ?? parameter?.shapeRef;
  const self = request.state?.principalRef;
  const candidates = (request.principals ?? []).filter((p) =>
    rr.ownership === "self" ? p.id === self : rr.ownership === "other" ? p.id !== self : true,
  );
  for (const p of candidates) {
    for (const owned of p.owns ?? []) {
      if (entityRef && owned.entityRef !== entityRef) continue;
      if (shapeRef && owned.shapeRef && owned.shapeRef !== shapeRef) continue;
      if (owned.literal !== undefined) return owned.literal as JsonValue;
    }
  }
  return undefined;
}

function resolveSource(
  source: Input | Variable,
  name: string,
  ctx: { request: TransformRequest; unresolved: TransformDiagnostic[]; origin: EffectiveInput["source"]; parameter?: HttpParameter; variables: Variable[]; depth: number },
): JsonValue | undefined {
  const { request, unresolved, origin } = ctx;
  const miss = (code: TransformDiagnostic["code"], message: string, target = name, value: JsonValue = placeholder(name)) => {
    unresolved.push({ code, message, target, source: origin });
    return value;
  };
  if (source.literal !== undefined) return source.literal as JsonValue;
  if (source.expression !== undefined) {
    const { value, unresolved: missing } = renderTemplate(source.expression, request.scope ?? {});
    for (const e of missing) unresolved.push({ code: "unresolved-expression", message: `Runtime expression ${e.source} is unresolved.`, target: e.source, source: origin });
    if (value === undefined) return source.expression.startsWith("$") ? `{${source.expression}}` : source.expression;
    return value as JsonValue;
  }
  if ("variable" in source && source.variable !== undefined) {
    const variable = ctx.variables.find((v) => v.name === source.variable);
    if (!variable || ctx.depth > 4) return miss("unresolved-variable", `Variable ${source.variable} is not declared on the Observation.`, source.variable);
    const supplied = request.values?.[variable.name];
    if (supplied !== undefined) return supplied;
    return resolveSource(variable, variable.name, { ...ctx, depth: ctx.depth + 1 });
  }
  if (source.roleRelative) {
    const value = ownedValue(request, source as Input, ctx.parameter);
    if (value !== undefined) return value;
    return miss("unresolved-role-relative", `No Principal owns a value for ${name} (ownership: ${source.roleRelative.ownership}).`);
  }
  if (source.computed) return miss("needs-computed-value", `${name} is computed by ${source.computed.fn}; the engine supplies it.`);
  if (source.generated) return miss("needs-generated-value", `${name} needs a generated value${source.generated.strategy ? ` (${source.generated.strategy})` : ""}.`);
  if (source.external) return miss("needs-external-value", source.external.prompt ?? `${name} is supplied by the tester.`);
  if (source.fuzz) {
    unresolved.push({ code: "fuzz-insertion-point", message: `${name} is an insertion point${source.fuzz.payloadSet ? ` (${source.fuzz.payloadSet})` : ""}.`, target: name, source: origin });
    return `§${name}§`;
  }
  return undefined;
}

function resolveInput(e: EffectiveInput, request: TransformRequest, unresolved: TransformDiagnostic[]): JsonValue | undefined {
  const supplied = request.values?.[e.input.parameter ?? e.name] ?? request.values?.[e.name];
  if (supplied !== undefined) return supplied;
  const variables = request.observation?.variables ?? [];
  const value = resolveSource(e.input, e.name, { request, unresolved, origin: e.source, parameter: e.parameter, variables, depth: 0 });
  if (value !== undefined) return value;

  const shapeRef = e.input.shapeRef ?? e.parameter?.shapeRef;
  if (shapeRef && request.shapeValues?.[shapeRef] !== undefined) return request.shapeValues[shapeRef];
  if (e.parameter?.presence === "required") {
    unresolved.push({
      code: shapeRef ? "unresolved-shape-value" : "missing-required-value",
      message: `Required ${e.location} parameter ${e.name} has no value.`,
      target: shapeRef ?? e.name,
      source: e.source,
    });
    return placeholder(e.name);
  }
  return undefined;
}

function setJsonPointer(root: Record<string, JsonValue>, pointer: string, value: JsonValue) {
  const parts = pointer.replace(/^\//, "").split("/").filter(Boolean).map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  if (!parts.length) return;
  let cursor: Record<string, JsonValue> | JsonValue[] = root;
  parts.forEach((part, i) => {
    const set = (v: JsonValue) => (Array.isArray(cursor) ? (cursor[Number(part)] = v) : (cursor[part] = v));
    if (i === parts.length - 1) return void set(value);
    const next = Array.isArray(cursor) ? cursor[Number(part)] : cursor[part];
    if (next && typeof next === "object") cursor = next;
    else {
      const container: Record<string, JsonValue> | JsonValue[] = /^\d+$/.test(parts[i + 1]!) ? [] : {};
      set(container);
      cursor = container;
    }
  });
}

const HTTP_LOCATIONS = new Set(["path", "query", "header", "cookie", "body"]);

function collectInputs(request: TransformRequest, diagnostics: TransformDiagnostic[]): EffectiveInput[] {
  const rep = request.interaction.representation as RestRepresentation | DocumentRepresentation;
  const parameters = (rep.parameters ?? []) as HttpParameter[];
  const byName = new Map(parameters.map((p) => [p.name, p]));
  const out: EffectiveInput[] = [];

  for (const input of request.state?.request?.inputs ?? []) {
    const name = input.name ?? input.parameter ?? "";
    if (!input.location || !HTTP_LOCATIONS.has(input.location)) {
      diagnostics.push({ code: "unknown-parameter", message: `State input ${name} has no HTTP location.`, target: name, source: "state" });
      continue;
    }
    out.push({ input, name, location: input.location as HttpLocation, bodyPath: input.bodyPath, source: "state" });
  }

  const consumed = new Set<string>();
  for (const input of request.observation?.inputs ?? []) {
    const parameter = input.parameter ? byName.get(input.parameter) : undefined;
    const name = input.parameter ?? input.name ?? "";
    const location = (parameter?.in ?? input.location) as HttpLocation | undefined;
    if (!location || !HTTP_LOCATIONS.has(location)) {
      diagnostics.push({ code: "unknown-parameter", message: `Observation input ${name} matches no parameter and has no HTTP location.`, target: name, source: "observation" });
      continue;
    }
    if (parameter) consumed.add(parameter.name);
    out.push({ input, name, location, bodyPath: input.bodyPath ?? parameter?.bodyPath, source: "observation", parameter });
  }

  for (const parameter of parameters) {
    if (consumed.has(parameter.name)) continue;
    out.push({ input: { parameter: parameter.name } as Input, name: parameter.name, location: parameter.in, bodyPath: parameter.bodyPath, source: "parameter", parameter });
  }
  return out;
}

export function transformHttpRequest(request: TransformRequest): TransformResult {
  const unresolved: TransformDiagnostic[] = [];
  const diagnostics: TransformDiagnostic[] = [];
  const { protocol } = request.interaction;
  if (protocol !== "rest" && protocol !== "document") {
    diagnostics.push({ code: "unsupported-protocol", message: `Protocol ${protocol} is not supported; only rest and document.` });
  }
  const rep = request.interaction.representation as RestRepresentation | DocumentRepresentation;
  const headers = new Map<string, { name: string; value: string }>();
  const setHeader = (name: string, value: string) => headers.set(name.toLowerCase(), { name, value });
  const cookies: string[] = [];
  const query = new URLSearchParams();
  const bodyInputs: Array<{ e: EffectiveInput; value: JsonValue }> = [];
  let path = rep.path ?? "/";

  for (const e of collectInputs(request, diagnostics)) {
    const value = resolveInput(e, request, unresolved);
    if (value === undefined) continue;
    const text = stringify(value);
    switch (e.location) {
      case "path":
        path = path.replaceAll(`{${e.name}}`, encodePathValue(text));
        break;
      case "query":
        if (Array.isArray(value) && e.parameter?.repeatable) value.forEach((v) => query.append(e.name, stringify(v)));
        else query.append(e.name, text);
        break;
      case "header":
        setHeader(e.name, text);
        break;
      case "cookie":
        cookies.push(`${e.name}=${encodeURIComponent(text)}`);
        break;
      case "body":
        bodyInputs.push({ e, value });
        break;
    }
  }
  if (cookies.length) setHeader("Cookie", cookies.join("; "));

  const contentType = rep.requestContentType ?? (bodyInputs.length ? "application/json" : undefined);
  let body: string | undefined;
  if (bodyInputs.length && /json/.test(contentType ?? "")) {
    const whole = bodyInputs.find(({ e }) => !e.bodyPath || e.bodyPath === "/");
    if (whole) body = JSON.stringify(whole.value, null, 2);
    else {
      const doc: Record<string, JsonValue> = {};
      bodyInputs.forEach(({ e, value }) => setJsonPointer(doc, e.bodyPath!, value));
      body = JSON.stringify(doc, null, 2);
    }
  } else if (bodyInputs.length && contentType?.includes("application/x-www-form-urlencoded")) {
    const form = new URLSearchParams();
    bodyInputs.forEach(({ e, value }) => form.append(e.bodyPath ?? e.name, stringify(value)));
    body = form.toString();
  } else if (bodyInputs.length && contentType?.includes("multipart/form-data")) {
    const boundary = "WASMSBoundary";
    body =
      bodyInputs.map(({ e, value }) => `--${boundary}\r\nContent-Disposition: form-data; name="${e.bodyPath ?? e.name}"\r\n\r\n${stringify(value)}`).join("\r\n") +
      `\r\n--${boundary}--`;
    setHeader("Content-Type", `multipart/form-data; boundary=${boundary}`);
  } else if (bodyInputs.length) {
    diagnostics.push({ code: "unsupported-content-type", message: `Body serialization for ${contentType} is not implemented.`, source: "parameter" });
    body = stringify(bodyInputs[0]!.value);
  }
  if (body && contentType && !headers.has("content-type")) setHeader("Content-Type", contentType);

  const baseUrl = request.targetScope.baseUrl;
  let url = `${baseUrl ?? "${baseUrl}"}${path}`;
  let host = "${host}";
  if (!baseUrl) {
    unresolved.push({ code: "missing-base-url", message: `Target Scope ${request.targetScope.id} has no baseUrl.`, target: request.targetScope.id, source: "target" });
    if (query.size) url += `?${query.toString()}`;
  } else {
    try {
      const parsed = new URL(path.replace(/^\//, ""), baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
      query.forEach((v, k) => parsed.searchParams.append(k, v));
      url = restorePlaceholders(parsed.toString());
      host = parsed.host;
      path = restorePlaceholders(`${parsed.pathname}${parsed.search}`);
    } catch {
      diagnostics.push({ code: "invalid-base-url", message: `Target Scope baseUrl ${baseUrl} is not a usable HTTP URL.`, target: baseUrl, source: "target" });
    }
  }

  if (!headers.has("host")) setHeader("Host", host);
  const httpVersion = request.httpVersion ?? "HTTP/1.1";
  const raw = [`${rep.method} ${path} ${httpVersion}`, ...[...headers.values()].map(({ name, value }) => `${name}: ${value}`), "", body ?? ""].join("\r\n");
  return { request: { method: rep.method, url, protocol: httpVersion, headers: [...headers.values()], body, raw }, unresolved, diagnostics };
}

/** @deprecated 0.5 name; use transformHttpRequest. */
export const transformRestRequest = transformHttpRequest;
