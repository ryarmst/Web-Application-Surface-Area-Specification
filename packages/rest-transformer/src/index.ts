export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type ParameterLocation = "path" | "query" | "header" | "cookie" | "body";

export interface DataBinding {
  fieldRef?: string;
  entityRef?: string;
  role?: string;
}

export interface InputValue {
  name: string;
  description?: string;
  parameter?: string;
  location?: ParameterLocation;
  bodyPath?: string;
  value?: JsonValue;
  from?: string;
  data?: DataBinding;
  required?: boolean;
}

export interface RestParameter {
  name: string;
  in: ParameterLocation;
  bodyPath?: string;
  description?: string;
  required?: boolean;
  contentType?: string;
  dataType?: string;
  data?: DataBinding;
}

export interface RestRepresentation {
  formType: "rest";
  method: string;
  path: string;
  parameters?: RestParameter[];
  requestContentType?: string;
}

export interface Interaction {
  id: string;
  name?: string;
  description?: string;
  representation: RestRepresentation;
}

export interface Observation {
  id: string;
  description?: string;
  stateRef: string;
  inputs?: InputValue[];
}

export interface State {
  id: string;
  name?: string;
  principalRef?: string;
  request?: {
    inputs?: InputValue[];
  };
}

export interface TargetScope {
  id: string;
  baseUrl?: string;
  protocol?: string;
}

export interface TransformDiagnostic {
  code:
    | "missing-base-url"
    | "missing-required-value"
    | "unresolved-variable"
    | "unresolved-expression"
    | "unresolved-data-binding"
    | "unknown-parameter"
    | "unsupported-content-type"
    | "invalid-base-url";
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
  values?: Record<string, JsonValue>;
  runtimeValues?: Record<string, JsonValue>;
  dataValues?: Record<string, JsonValue>;
}

export interface TransformResult {
  request: RawHttpRequest;
  unresolved: TransformDiagnostic[];
  diagnostics: TransformDiagnostic[];
}

interface EffectiveInput extends InputValue {
  location: ParameterLocation;
  bodyPath?: string;
  source: "state" | "observation" | "parameter";
  parameterDefinition?: RestParameter;
}

const stringifyValue = (value: JsonValue): string =>
  typeof value === "string" ? value : JSON.stringify(value);

function encodePathValue(value: string) {
  const placeholders: string[] = [];
  const protectedValue = value.replace(/\$\{[^}]+\}/g, (placeholder) => {
    placeholders.push(placeholder);
    return `WASMSPLACEHOLDER${placeholders.length - 1}`;
  });
  let encoded = encodeURIComponent(protectedValue);
  placeholders.forEach((placeholder, index) => {
    encoded = encoded.replace(`WASMSPLACEHOLDER${index}`, placeholder);
  });
  return encoded;
}

const restoreVariablePlaceholders = (value: string) =>
  value.replace(/\$%7B([A-Za-z_][A-Za-z0-9_-]*)%7D/gi, (_token, name: string) => `\${${name}}`);

function interpolate(
  value: JsonValue,
  request: TransformRequest,
  input: EffectiveInput,
  unresolved: TransformDiagnostic[],
): JsonValue {
  if (typeof value !== "string") return value;

  let rendered = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_-]*)\}/g, (token, name: string) => {
    const replacement = request.values?.[name];
    if (replacement === undefined) {
      unresolved.push({
        code: "unresolved-variable",
        message: `No value was supplied for variable ${name}.`,
        target: name,
        source: input.source,
      });
      return token;
    }
    return stringifyValue(replacement);
  });

  rendered = rendered.replace(/\{(\$[^}]+)\}/g, (token, expression: string) => {
    const replacement = request.runtimeValues?.[expression];
    if (replacement === undefined) {
      unresolved.push({
        code: "unresolved-expression",
        message: `Runtime expression ${expression} is unresolved.`,
        target: expression,
        source: input.source,
      });
      return token;
    }
    return stringifyValue(replacement);
  });

  return rendered;
}

function resolveInput(
  input: EffectiveInput,
  request: TransformRequest,
  unresolved: TransformDiagnostic[],
): JsonValue | undefined {
  const supplied =
    request.values?.[input.parameter ?? input.name] ??
    request.values?.[input.name];
  if (supplied !== undefined) return supplied;

  if (input.value !== undefined) return interpolate(input.value, request, input, unresolved);

  if (input.from) {
    const value = request.runtimeValues?.[input.from];
    if (value !== undefined) return value;
    unresolved.push({
      code: "unresolved-expression",
      message: `Runtime expression ${input.from} is unresolved.`,
      target: input.from,
      source: input.source,
    });
    return `\${${input.from}}`;
  }

  const fieldRef = input.data?.fieldRef ?? input.parameterDefinition?.data?.fieldRef;
  if (fieldRef) {
    const value = request.dataValues?.[fieldRef];
    if (value !== undefined) return value;
    unresolved.push({
      code: "unresolved-data-binding",
      message: `No runtime value is available for Data Model field ${fieldRef}.`,
      target: fieldRef,
      source: input.source,
    });
    return `\${data:${fieldRef}}`;
  }

  if (input.required || input.parameterDefinition?.required) {
    unresolved.push({
      code: "missing-required-value",
      message: `Required ${input.location} input ${input.parameter ?? input.name} has no value source.`,
      target: input.parameter ?? input.name,
      source: input.source,
    });
    return `\${${input.parameter ?? input.name}}`;
  }

  return undefined;
}

function setHeader(headers: Map<string, { name: string; value: string }>, name: string, value: string) {
  headers.set(name.toLowerCase(), { name, value });
}

function setJsonPointer(root: Record<string, JsonValue>, pointer: string, value: JsonValue) {
  const parts = pointer
    .replace(/^\//, "")
    .split("/")
    .filter(Boolean)
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));

  if (parts.length === 0) return;
  let cursor: Record<string, JsonValue> | JsonValue[] = root;
  parts.forEach((part, index) => {
    if (index === parts.length - 1) {
      if (Array.isArray(cursor)) cursor[Number(part)] = value;
      else cursor[part] = value;
      return;
    }
    const nextPart = parts[index + 1]!;
    const container: Record<string, JsonValue> | JsonValue[] = /^\d+$/.test(nextPart) ? [] : {};
    const next = Array.isArray(cursor) ? cursor[Number(part)] : cursor[part];
    if (!next || typeof next !== "object") {
      if (Array.isArray(cursor)) cursor[Number(part)] = container;
      else cursor[part] = container;
      cursor = container;
    } else {
      cursor = next;
    }
  });
}

function collectInputs(request: TransformRequest, diagnostics: TransformDiagnostic[]): EffectiveInput[] {
  const parameters = request.interaction.representation.parameters ?? [];
  const byName = new Map(parameters.map((parameter) => [parameter.name, parameter]));
  const inputs: EffectiveInput[] = [];

  for (const input of request.state?.request?.inputs ?? []) {
    if (!input.location) {
      diagnostics.push({
        code: "unknown-parameter",
        message: `State input ${input.name} has no wire location.`,
        target: input.name,
        source: "state",
      });
      continue;
    }
    inputs.push({ ...input, location: input.location, source: "state" });
  }

  const consumed = new Set<string>();
  for (const input of request.observation?.inputs ?? []) {
    const parameter = byName.get(input.parameter ?? input.name);
    const location = input.location ?? parameter?.in;
    if (!location) {
      diagnostics.push({
        code: "unknown-parameter",
        message: `Observation input ${input.name} does not match a representation parameter and has no location.`,
        target: input.name,
        source: "observation",
      });
      continue;
    }
    if (parameter) consumed.add(parameter.name);
    inputs.push({
      ...input,
      location,
      bodyPath: input.bodyPath ?? parameter?.bodyPath,
      source: "observation",
      parameterDefinition: parameter,
    });
  }

  for (const parameter of parameters) {
    if (consumed.has(parameter.name)) continue;
    inputs.push({
      name: parameter.name,
      description: parameter.description,
      parameter: parameter.name,
      location: parameter.in,
      bodyPath: parameter.bodyPath,
      required: parameter.required,
      data: parameter.data,
      source: "parameter",
      parameterDefinition: parameter,
    });
  }

  return inputs;
}

export function transformRestRequest(request: TransformRequest): TransformResult {
  const unresolved: TransformDiagnostic[] = [];
  const diagnostics: TransformDiagnostic[] = [];
  const representation = request.interaction.representation;
  const headers = new Map<string, { name: string; value: string }>();
  const cookies: string[] = [];
  const query = new URLSearchParams();
  const bodyInputs: Array<{ input: EffectiveInput; value: JsonValue }> = [];
  let path = representation.path;

  for (const input of collectInputs(request, diagnostics)) {
    const value = resolveInput(input, request, unresolved);
    if (value === undefined) continue;
    const text = stringifyValue(value);

    switch (input.location) {
      case "path":
        path = path.replaceAll(`{${input.parameter ?? input.name}}`, encodePathValue(text));
        break;
      case "query":
        if (Array.isArray(value)) value.forEach((entry) => query.append(input.name, stringifyValue(entry)));
        else query.append(input.name, text);
        break;
      case "header":
        setHeader(headers, input.name, text);
        break;
      case "cookie":
        cookies.push(`${input.name}=${encodeURIComponent(text)}`);
        break;
      case "body":
        bodyInputs.push({ input, value });
        break;
    }
  }

  if (cookies.length) setHeader(headers, "Cookie", cookies.join("; "));

  const contentType =
    representation.requestContentType ??
    bodyInputs.find(({ input }) => input.parameterDefinition?.contentType)?.input.parameterDefinition?.contentType ??
    (bodyInputs.length ? "application/json" : undefined);
  let body: string | undefined;

  if (bodyInputs.length && contentType?.includes("application/json")) {
    const wholeBody = bodyInputs.find(({ input }) => !input.bodyPath);
    if (wholeBody) {
      body = JSON.stringify(wholeBody.value, null, 2);
    } else {
      const document: Record<string, JsonValue> = {};
      bodyInputs.forEach(({ input, value }) => setJsonPointer(document, input.bodyPath ?? `/${input.name}`, value));
      body = JSON.stringify(document, null, 2);
    }
  } else if (bodyInputs.length && contentType?.includes("application/x-www-form-urlencoded")) {
    const form = new URLSearchParams();
    bodyInputs.forEach(({ input, value }) => form.append(input.bodyPath ?? input.name, stringifyValue(value)));
    body = form.toString();
  } else if (bodyInputs.length && contentType?.includes("multipart/form-data")) {
    const boundary = "WASMSBoundary";
    body = bodyInputs
      .map(({ input, value }) =>
        `--${boundary}\r\nContent-Disposition: form-data; name="${input.bodyPath ?? input.name}"\r\n\r\n${stringifyValue(value)}`,
      )
      .join("\r\n") + `\r\n--${boundary}--`;
    setHeader(headers, "Content-Type", `multipart/form-data; boundary=${boundary}`);
  } else if (bodyInputs.length) {
    diagnostics.push({
      code: "unsupported-content-type",
      message: `Body serialization for ${contentType ?? "unknown content type"} is not implemented.`,
      source: "parameter",
    });
    body = stringifyValue(bodyInputs[0]!.value);
  }

  if (body && contentType && !headers.has("content-type")) setHeader(headers, "Content-Type", contentType);

  let url = `${request.targetScope.baseUrl ?? "${baseUrl}"}${path}`;
  let host = "${host}";
  if (!request.targetScope.baseUrl) {
    unresolved.push({
      code: "missing-base-url",
      message: `Target Scope ${request.targetScope.id} has no baseUrl.`,
      target: request.targetScope.id,
      source: "target",
    });
    if (query.size) url += `?${query.toString()}`;
  } else {
    try {
      const baseUrl = request.targetScope.baseUrl.endsWith("/")
        ? request.targetScope.baseUrl
        : `${request.targetScope.baseUrl}/`;
      const parsed = new URL(path.replace(/^\//, ""), baseUrl);
      query.forEach((value, key) => parsed.searchParams.append(key, value));
      url = restoreVariablePlaceholders(parsed.toString());
      host = parsed.host;
      path = restoreVariablePlaceholders(`${parsed.pathname}${parsed.search}`);
    } catch {
      diagnostics.push({
        code: "invalid-base-url",
        message: `Target Scope baseUrl ${request.targetScope.baseUrl} is not a usable HTTP URL.`,
        target: request.targetScope.baseUrl,
        source: "target",
      });
    }
  }

  if (!headers.has("host")) setHeader(headers, "Host", host);
  const protocol = request.targetScope.protocol ?? "HTTP/1.1";
  const headerLines = [...headers.values()].map(({ name, value }) => `${name}: ${value}`);
  const raw = [
    `${representation.method} ${path} ${protocol}`,
    ...headerLines,
    "",
    body ?? "",
  ].join("\r\n");

  return {
    request: {
      method: representation.method,
      url,
      protocol,
      headers: [...headers.values()],
      body,
      raw,
    },
    unresolved,
    diagnostics,
  };
}
