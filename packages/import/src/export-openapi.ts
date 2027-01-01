// OpenAPI export (notes/plan-0.6.md, F24): one-way and lossy. REST Interactions
// become OpenAPI 3.1 operations; what OpenAPI has no place for (States,
// Observations' dispositions, Findings, Workflows, other protocols) is left out
// and listed in the report.
import { WASMS_VERSION, type AuthScheme, type Graph, type HttpParameter, type Interaction, type Interface, type Observation, type Shape, type ShapeRefOrInline, type State, type TargetScope } from "@wasms/core";
import { OPENAPI_EXTENSION, type OpenApiExtension } from "./openapi.js";

type Json = Record<string, unknown>;

export interface OpenApiExportReport {
  /** Operations written. */
  operations: number;
  /** What was left out, and why. */
  leftOut: Array<{ id?: string; name?: string; reason: string }>;
}

export interface OpenApiExport {
  document: Json;
  report: OpenApiExportReport;
}

const componentKey = (name: string) => name.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "Shape";

/** Interactions on REST Interfaces, as an OpenAPI 3.1 document. */
export function exportOpenApi(graph: Graph): OpenApiExport {
  const report: OpenApiExportReport = { operations: 0, leftOut: [] };
  const leave = (reason: string, id?: string, name?: string) => report.leftOut.push({ ...(id ? { id } : {}), ...(name ? { name } : {}), reason });
  const app = graph.application;
  const schemas: Record<string, Json> = {};
  const schemaNames = new Map<string, string>(); // Shape id -> component name
  const kindsLeft = new Set<string>();

  // ----- Shapes as JSON Schema -----
  const refTo = (id: string): Json => {
    let name = schemaNames.get(id);
    if (!name) {
      const doc = graph.get(id) as Shape | undefined;
      if (!doc) return {};
      const base = componentKey(doc.name ?? id);
      name = base;
      for (let i = 2; [...schemaNames.values()].includes(name); i++) name = `${base}_${i}`;
      schemaNames.set(id, name);
      schemas[name] = {}; // reserved before converting, for Shapes that refer to themselves
      schemas[name] = schemaOf(doc);
    }
    return { $ref: `#/components/schemas/${name}` };
  };
  const position = (p: ShapeRefOrInline | undefined): Json => (p?.shapeRef ? refTo(p.shapeRef) : p?.shape ? schemaOf(p.shape) : {});
  const nullable = (s: Json): Json => (typeof s.type === "string" ? { ...s, type: [s.type, "null"] } : { anyOf: [s, { type: "null" }] });
  const objectOf = (entries: Array<{ key: string; presence?: string; description?: string } & ShapeRefOrInline>): Json => {
    const properties: Json = {};
    const required: string[] = [];
    for (const e of entries) {
      let s = position(e);
      if (e.description && !s.description) s = s.$ref ? { ...s, description: e.description } : { ...s, description: e.description };
      if (e.presence === "nullable") s = nullable(s);
      properties[e.key] = s;
      if (e.presence === undefined || e.presence === "required" || e.presence === "nullable") required.push(e.key);
    }
    return { type: "object", properties, ...(required.length ? { required } : {}) };
  };
  function schemaOf(shape: Shape): Json {
    let s: Json;
    switch (shape.kind) {
      case "string":
        s = {
          type: "string",
          ...(shape.format ? { format: shape.format } : shape.tracking === "secret" ? { format: "password" } : {}),
          ...(shape.pattern ? { pattern: shape.pattern } : {}),
          ...(shape.minLength !== undefined ? { minLength: shape.minLength } : {}),
          ...(shape.maxLength !== undefined ? { maxLength: shape.maxLength } : {}),
        };
        break;
      case "uuid":
        s = { type: "string", format: "uuid" };
        break;
      case "datetime":
        s = { type: "string", format: shape.precision === "date" ? "date" : "date-time" };
        break;
      case "integer":
      case "number":
        s = { type: shape.kind, ...(shape.minimum !== undefined ? { minimum: shape.minimum } : {}), ...(shape.maximum !== undefined ? { maximum: shape.maximum } : {}) };
        break;
      case "boolean":
      case "null":
        s = { type: shape.kind };
        break;
      case "enum": {
        const values = (shape.values ?? []).map((v) => v.value);
        const types = [...new Set(values.map((v) => (v === null ? "null" : Number.isInteger(v) ? "integer" : typeof v)))];
        s = { ...(types.length === 1 && ["string", "integer", "number", "boolean"].includes(types[0]!) ? { type: types[0] } : {}), enum: values };
        break;
      }
      case "json-object":
        s = { ...objectOf(shape.properties ?? []), ...(shape.additionalMembers ? { additionalProperties: true } : {}) };
        break;
      case "urlencoded-form":
        s = objectOf(shape.fields ?? []);
        break;
      case "multipart-form":
        s = objectOf(shape.parts ?? []);
        break;
      case "json-array":
        s = { type: "array", items: position(shape.items), ...(shape.minItems !== undefined ? { minItems: shape.minItems } : {}), ...(shape.maxItems !== undefined ? { maxItems: shape.maxItems } : {}) };
        break;
      case "binary":
        s = { type: "string", format: "binary", ...(shape.contentType ? { contentMediaType: shape.contentType } : {}) };
        break;
      case "jwt":
        s = { type: "string", pattern: "^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]*$", description: "A JSON Web Token." };
        break;
      case "delimited-list":
        s = { type: "string" };
        break;
      case "opaque":
        s = {};
        break;
      default:
        kindsLeft.add(shape.kind);
        s = {};
    }
    if (shape.description) s.description = shape.description;
    if (shape.examples?.length) s.examples = shape.examples;
    return s;
  }

  // ----- security schemes -----
  const securitySchemes: Record<string, Json> = {};
  const schemeNames = new Map<string, string>(); // Auth Scheme id -> name, or "" when it has no OpenAPI form
  const schemeName = (id: string): string | undefined => {
    if (schemeNames.has(id)) return schemeNames.get(id) || undefined;
    const a = graph.get(id) as AuthScheme | undefined;
    const ident = a?.sessionIdentifiers?.[0];
    let s: Json | undefined;
    if (a?.type === "bearer-token") s = { type: "http", scheme: "bearer" };
    else if (a?.type === "basic") s = { type: "http", scheme: "basic" };
    else if (a?.type === "digest") s = { type: "http", scheme: "digest" };
    else if ((a?.type === "api-key" || a?.type === "session-cookie") && ident && ident.location !== "body") s = { type: "apiKey", in: ident.location, name: ident.name };
    else if ((a?.type === "oauth2" || a?.type === "oidc") && a.oauth2?.issuer && a.type === "oidc") s = { type: "openIdConnect", openIdConnectUrl: `${a.oauth2.issuer.replace(/\/$/, "")}/.well-known/openid-configuration` };
    else if (a?.type === "oauth2" || a?.type === "oidc") {
      const o = a.oauth2 ?? {};
      const flows: Json = {};
      const grants = new Set(o.grantTypes ?? []);
      if (o.tokenEndpoint && grants.has("client_credentials")) flows.clientCredentials = { tokenUrl: o.tokenEndpoint, scopes: {} };
      if (o.tokenEndpoint && grants.has("password")) flows.password = { tokenUrl: o.tokenEndpoint, scopes: {} };
      if (o.tokenEndpoint && o.authorizationEndpoint && (grants.has("authorization_code") || !grants.size)) flows.authorizationCode = { authorizationUrl: o.authorizationEndpoint, tokenUrl: o.tokenEndpoint, scopes: {} };
      if (o.authorizationEndpoint && grants.has("implicit")) flows.implicit = { authorizationUrl: o.authorizationEndpoint, scopes: {} };
      s = Object.keys(flows).length ? { type: "oauth2", flows } : { type: "http", scheme: "bearer", description: "OAuth 2.0 access token (the model records no endpoints for its flows)." };
    }
    if (!a || !s) {
      if (a) leave(`Auth Scheme type ${a.type} has no OpenAPI security scheme`, a.id, a.name);
      schemeNames.set(id, "");
      return undefined;
    }
    if (a.description && !s.description) s.description = a.description;
    const base = componentKey(a.name ?? a.id);
    let name = base;
    for (let i = 2; securitySchemes[name]; i++) name = `${base}_${i}`;
    securitySchemes[name] = s;
    schemeNames.set(id, name);
    return name;
  };

  // ----- servers: the Target Scope with most operations; the others per path -----
  // A request that the application sends is not an operation of its API.
  const rest = graph.interactions.filter((i) => i.protocol === "rest" && i.direction !== "outbound");
  for (const i of graph.interactions) {
    if (i.direction === "outbound") leave("outbound Interactions are requests that the application sends, which the export leaves out", i.id, i.name);
    else if (i.protocol !== "rest") leave(`${i.protocol} Interactions have no OpenAPI form (OpenAPI export covers REST only)`, i.id, i.name);
  }
  const scopeOf = (i: Interaction): TargetScope | undefined => {
    const iface = graph.interfaceOf(i);
    return iface ? graph.targetScopeOf(iface) : undefined;
  };
  const perScope = new Map<string, number>();
  for (const i of rest) {
    const s = scopeOf(i);
    if (s?.baseUrl) perScope.set(s.id, (perScope.get(s.id) ?? 0) + 1);
  }
  const primary = [...perScope].sort((a, b) => b[1] - a[1])[0]?.[0];
  const primaryScope = primary ? (graph.get(primary) as TargetScope) : undefined;

  // ----- operations -----
  const paths: Record<string, Json> = {};
  const pathServer = new Map<string, string | undefined>(); // path -> base URL of its operations
  const operationIds = new Set<string>();
  const anonymousStates = new Set(graph.states.filter((s: State) => !s.principalRef && !s.authSchemeRef).map((s) => s.id));
  for (const interaction of rest) {
    const rep = interaction.representation as { method: string; path: string; parameters?: HttpParameter[]; requestContentType?: string; responseContentType?: string; operationId?: string; discriminator?: unknown };
    const scope = scopeOf(interaction);
    const base = scope?.baseUrl?.replace(/\/+$/, "");
    const path = rep.path.startsWith("/") ? rep.path : `/${rep.path}`;
    const method = rep.method.toLowerCase();
    if (!["get", "put", "post", "delete", "options", "head", "patch", "trace"].includes(method)) {
      leave(`method ${rep.method} has no OpenAPI operation`, interaction.id, interaction.name);
      continue;
    }
    if (pathServer.has(path) && pathServer.get(path) !== base) {
      leave(`the path ${path} is also on another Target Scope; OpenAPI gives each path one server`, interaction.id, interaction.name);
      continue;
    }
    const item = (paths[path] ??= {});
    if (item[method]) {
      leave(`another Interaction already has ${rep.method} ${path} (a discriminator or request type tells them apart in WASMS; OpenAPI has one operation per method and path)`, interaction.id, interaction.name);
      continue;
    }
    pathServer.set(path, base);
    if (base && scope?.id !== primary) item.servers = [{ url: base }];
    if (rep.discriminator) leave("its discriminator has no OpenAPI form; the operation is written without it", interaction.id, interaction.name);
    const ext = (interaction.extensions?.[OPENAPI_EXTENSION] ?? {}) as OpenApiExtension;

    // Parameters, and path parameters the template names but the model does not list.
    const all = rep.parameters ?? [];
    const parameters: Json[] = [];
    // An `x-` location has no OpenAPI form.
    for (const p of all.filter((x) => x.in !== "body" && !x.in.startsWith("x-"))) {
      const required = p.in === "path" || p.presence === undefined || p.presence === "required";
      let schema = position(p);
      if (p.presence === "nullable") schema = nullable(schema);
      parameters.push({ name: p.name, in: p.in, ...(required ? { required: true } : {}), ...(p.description ? { description: p.description } : {}), schema });
    }
    for (const m of path.matchAll(/\{([^}]+)\}/g)) if (!parameters.some((p) => p.in === "path" && p.name === m[1])) parameters.push({ name: m[1], in: "path", required: true, schema: { type: "string" } });

    // The request body, rebuilt from the body parameters' paths.
    const bodyParams = all.filter((x) => x.in === "body");
    let requestBody: Json | undefined;
    if (bodyParams.length) {
      const type = rep.requestContentType ?? "application/json";
      // Without a bodyPath a parameter is the whole body, except among form fields, where its name is the field.
      const isWhole = (b: HttpParameter) => (b.bodyPath ? b.bodyPath === "/" : bodyParams.length === 1 || /json/.test(type));
      const whole = bodyParams.find(isWhole);
      let schema: Json;
      if (whole && bodyParams.length === 1) schema = position(whole);
      else {
        if (whole) leave("its whole-body parameter is left out, since other parameters describe the body's members", interaction.id, interaction.name);
        schema = { type: "object", properties: {} };
        for (const b of bodyParams.filter((x) => !isWhole(x))) {
          const keys = (b.bodyPath ?? b.name).replace(/^\//, "").split("/").map((k) => k.replace(/~1/g, "/").replace(/~0/g, "~"));
          let at = schema;
          keys.forEach((k, i) => {
            const props = (at.properties ??= {}) as Json;
            if (i === keys.length - 1) {
              let s = position(b);
              if (b.description && !s.description) s = { ...s, description: b.description };
              if (b.presence === "nullable") s = nullable(s);
              props[k] = s;
              if (b.presence === undefined || b.presence === "required" || b.presence === "nullable") at.required = [...new Set([...((at.required as string[] | undefined) ?? []), k])];
            } else at = (props[k] ??= { type: "object", properties: {} }) as Json;
          });
        }
      }
      requestBody = { required: bodyParams.some((b) => b.presence === undefined || b.presence === "required"), content: { [type]: { schema } } };
      for (const t of ext.otherRequestTypes ?? []) (requestBody.content as Json)[t] = {};
    }

    // Responses: documented ones, then what the Observations show for other statuses.
    const responses: Json = {};
    for (const r of ext.responses ?? []) {
      responses[r.status] = { description: r.description ?? "", ...(r.contentType ? { content: { [r.contentType]: r.body ? { schema: position(r.body) } : {} } } : {}) };
    }
    const byStatus = new Map<number, Observation[]>();
    for (const o of interaction.observations ?? []) if (o.response?.status) (byStatus.get(o.response.status) ?? byStatus.set(o.response.status, []).get(o.response.status)!).push(o);
    for (const [status, obs] of [...byStatus].sort((a, b) => a[0] - b[0])) {
      if (responses[String(status)] || responses[`${String(status)[0]}XX`]) continue;
      const withBody = obs.find((o) => o.response?.body);
      const type = obs.find((o) => o.response?.contentType)?.response?.contentType;
      const dispositions = [...new Set(obs.map((o) => o.disposition).filter(Boolean))];
      responses[String(status)] = {
        description: `Observed${dispositions.length ? ` (${dispositions.join(", ")})` : ""}: ${obs.map((o) => o.name ?? o.id).join("; ")}`,
        ...(type ? { content: { [type]: withBody?.response?.body ? { schema: position(withBody.response.body) } : {} } } : {}),
      };
    }
    if (!Object.keys(responses).length) responses.default = { description: "No response is documented or observed." };

    // Security: the operation's own, or the Interface's schemes; an Observation of an anonymous State that was allowed makes it optional.
    const iface = graph.interfaceOf(interaction) as Interface | undefined;
    let security: Json[] | undefined;
    if (ext.security) {
      // {} means anonymous access, so an alternative none of whose schemes can be written is left out instead.
      const alternatives = ext.security.map((alt) => ({ open: !alt.length, names: alt.map(schemeName).filter((n): n is string => !!n) }));
      const kept = alternatives.filter((a) => a.open || a.names.length);
      if (kept.length < alternatives.length) leave("a security requirement names only Auth Schemes that are gone or have no OpenAPI form; the operation is written without it", interaction.id, interaction.name);
      if (kept.length || !alternatives.length) security = kept.map((a) => Object.fromEntries(a.names.map((n) => [n, []])));
    }
    else if (iface?.authSchemeRefs?.length) {
      security = iface.authSchemeRefs.map(schemeName).filter((n): n is string => !!n).map((n) => ({ [n]: [] }));
      if ((interaction.observations ?? []).some((o) => anonymousStates.has(o.stateRef) && o.disposition === "allowed")) security.push({});
      if (!security.length) security = undefined;
    }

    let operationId = rep.operationId ?? interaction.name.replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : "")).replace(/^./, (c) => c.toLowerCase());
    operationId ||= interaction.id; // a name without Latin letters or digits
    const base0 = operationId;
    for (let n = 2; operationIds.has(operationId); n++) operationId = `${base0}${n}`;
    operationIds.add(operationId);
    item[method] = {
      ...(interaction.group ? { tags: [interaction.group] } : {}),
      summary: interaction.name,
      ...(interaction.description && interaction.description !== interaction.name ? { description: interaction.description } : {}),
      operationId,
      ...(parameters.length ? { parameters } : {}),
      ...(requestBody ? { requestBody } : {}),
      responses,
      ...(security ? { security } : {}),
      ...(ext.deprecated ? { deprecated: true } : {}),
    };
    report.operations++;
  }
  for (const kind of kindsLeft) leave(`Shapes of kind ${kind} have no JSON Schema form and are written as {}`);

  // What OpenAPI has no place for.
  const counts: Array<[number, string]> = [
    [graph.states.length, "States"],
    [graph.principals.length, "Principals"],
    [graph.roles.length, "Roles"],
    [graph.findings.length, "Findings"],
    [graph.workflows.length, "Workflows"],
    [graph.entities.length, "Entities"],
    [graph.controls.length, "Controls"],
    [graph.contexts.length, "Contexts"],
    [rest.reduce((n, i) => n + (i.observations?.length ?? 0), 0), "Observations (only their statuses and body Shapes are kept, as responses)"],
  ];
  for (const [n, what] of counts) if (n) leave(`${n} ${what}: OpenAPI has no place for them`);

  const version = (app?.extensions?.[OPENAPI_EXTENSION] as { version?: string } | undefined)?.version;
  const document: Json = {
    openapi: "3.1.0",
    info: {
      title: app?.name ?? "WASMS model",
      version: version ?? "0.0.0",
      ...(app?.description ? { description: app.description } : {}),
      "x-generated-by": `wasms export openapi (WASMS ${WASMS_VERSION})`,
    },
    ...(primaryScope?.baseUrl ? { servers: [{ url: primaryScope.baseUrl.replace(/\/+$/, "") }] } : {}),
    paths: Object.fromEntries(Object.entries(paths).sort(([a], [b]) => a.localeCompare(b))),
    ...(Object.keys(schemas).length || Object.keys(securitySchemes).length
      ? { components: { ...(Object.keys(schemas).length ? { schemas } : {}), ...(Object.keys(securitySchemes).length ? { securitySchemes } : {}) } }
      : {}),
  };
  return { document, report };
}
