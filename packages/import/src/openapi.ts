// OpenAPI 3.0 and 3.1 import (notes/m5-plan.md, phase S5). A spec documents an
// API: it becomes Target Scopes, a `rest` Interface per server, Interactions,
// Shapes and Auth Schemes, all with provenance `origin: documented`. A spec has
// no States, so it creates no Observations; the responses it documents are kept
// on each Interaction under extensions["x-wasms-openapi"] for `wasms export openapi`.
//
// planOpenApi is pure, like planImport: current documents in, documents to write out.
import { parse as parseYaml } from "yaml";
import {
  Graph,
  canonicalJson,
  interactionSignature,
  newId,
  normalizeContentType,
  safeDecode,
  safetyForMethod,
  schemaUrl,
  type Application,
  type AuthScheme,
  type ChildEntry,
  type HttpParameter,
  type Interaction,
  type Interface,
  type Provenance,
  type Shape,
  type ShapeDocument,
  type ShapeRefOrInline,
  type TargetScope,
  type WasmsDocument,
} from "@wasms/core";
import { ImportError } from "./har.js";
import { inferOperations, operationsNote } from "./infer-operation.js";

/** The provenance source of everything the OpenAPI importer writes. */
export const OPENAPI_SOURCE = "wasms import openapi";
/** Where Interactions keep what the spec says that WASMS has no field for. */
export const OPENAPI_EXTENSION = "x-wasms-openapi";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** A documented response, as kept on an Interaction. */
export interface DocumentedResponse {
  /** A status code, a range such as `4XX`, or `default`. */
  status: string;
  description?: string;
  contentType?: string;
  body?: ShapeRefOrInline;
}

/** What an Interaction keeps under extensions["x-wasms-openapi"]. */
export interface OpenApiExtension {
  responses?: DocumentedResponse[];
  /** The operation's security (its own, or the document's): alternatives, each a list of Auth Scheme ids; `[[]]` means none needed. */
  security?: string[][];
  /** Request media types the spec also accepts. WASMS models one per Interaction. */
  otherRequestTypes?: string[];
  deprecated?: boolean;
}

export interface OpenApiDocument extends Json {
  openapi: string;
}

/** Reads an OpenAPI 3.0 or 3.1 document, in JSON or YAML. */
export function parseOpenApi(text: string): OpenApiDocument {
  const clean = text.replace(/^﻿/, "");
  let parsed: unknown;
  try {
    parsed = /^\s*\{/.test(clean) ? JSON.parse(clean) : parseYaml(clean, { maxAliasCount: 1000 });
  } catch (err) {
    throw new ImportError(`not an OpenAPI document: ${(err as Error).message}`);
  }
  if (!isObject(parsed)) throw new ImportError("not an OpenAPI document: expected an object");
  if (typeof parsed.swagger === "string") throw new ImportError(`Swagger ${parsed.swagger} is not supported: convert it to OpenAPI 3 first`);
  const version = parsed.openapi;
  if (typeof version !== "string" || !/^3\.[01]\./.test(version)) throw new ImportError(`not an OpenAPI 3.0 or 3.1 document (openapi: ${JSON.stringify(version ?? null)})`);
  if (!isObject(parsed.paths) && !isObject(parsed.webhooks)) throw new ImportError("the OpenAPI document has no paths");
  return parsed as OpenApiDocument;
}

export interface OpenApiPlanOptions {
  /** Slug and name for a new Application, when the model has none yet (default name: info.title). */
  slug?: string;
  name?: string;
  /** Where the spec came from (a file name), recorded as provenance.sourceRef. */
  sourceRef?: string;
  /** Base URL for every operation, in place of the spec's servers (needed when they are relative). */
  baseUrl?: string;
}

export interface OpenApiReport {
  /** Operations in the spec. */
  operations: number;
  created: Record<string, number>;
  updated: Record<string, number>;
  /** Interactions already in the model (from traffic or by hand) that the spec documents. */
  matched: number;
  /** Notes for the person running the import, such as parts of the spec left out. */
  notes: string[];
}

export interface OpenApiPlan {
  /** Documents created or changed, in full. */
  documents: WasmsDocument[];
  report: OpenApiReport;
}

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;
/** Header parameters OpenAPI says to ignore: they are described elsewhere in the spec. */
const RESERVED_HEADERS = new Set(["accept", "content-type", "authorization"]);
const INLINE_DEPTH = 6;
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const count = (record: Record<string, number>, key: string) => (record[key] = (record[key] ?? 0) + 1);

function scopeCovers(scope: TargetScope, url: string): boolean {
  if (!scope.baseUrl) return false;
  const base = scope.baseUrl.replace(/\/$/, "");
  return url === base || url.startsWith(`${base}/`) || url.startsWith(`${base}?`);
}

/** The preferred media type of a content map: JSON, then any +json, then forms, then the first. */
function preferredMedia(content: unknown): string | undefined {
  if (!isObject(content)) return undefined;
  const types = Object.keys(content);
  return (
    types.find((t) => normalizeContentType(t) === "application/json") ??
    types.find((t) => /\+json$|\/json$/.test(normalizeContentType(t) ?? "")) ??
    types.find((t) => normalizeContentType(t) === "application/x-www-form-urlencoded") ??
    types.find((t) => normalizeContentType(t) === "multipart/form-data") ??
    types[0]
  );
}

export function planOpenApi(existing: WasmsDocument[], spec: OpenApiDocument, options: OpenApiPlanOptions = {}): OpenApiPlan {
  const sourceRef = options.sourceRef;
  const before = new Map(existing.map((d) => [d.id, canonicalJson(d)]));
  const graph = new Graph(existing.map((d) => structuredClone(d)));
  const report: OpenApiReport = { operations: 0, created: {}, updated: {}, matched: 0, notes: [] };
  const note = (text: string) => {
    if (!report.notes.includes(text)) report.notes.push(text);
  };
  const add = <T extends WasmsDocument>(doc: T): T => {
    graph.add(doc);
    return doc;
  };
  const provenance = (confidence = 0.8): Provenance => ({ origin: "documented", verified: false, confidence, source: OPENAPI_SOURCE, ...(sourceRef ? { sourceRef } : {}) });
  /** Records the spec as a second source of a fact that something else recorded first. */
  const corroborate = (doc: { provenance?: Provenance }) => {
    const p = doc.provenance;
    if (!p || p.source === OPENAPI_SOURCE || (p.corroboratedBy ?? []).some((c) => c.source === OPENAPI_SOURCE)) return;
    p.corroboratedBy = [...(p.corroboratedBy ?? []), { origin: "documented", source: OPENAPI_SOURCE, ...(sourceRef ? { sourceRef } : {}) }];
  };
  const info = isObject(spec.info) ? spec.info : {};
  const title = typeof info.title === "string" && info.title.trim() ? info.title.trim() : undefined;

  // ----- $ref resolution (local references only) -----
  const resolvePointer = (ref: string): unknown => {
    if (!ref.startsWith("#/")) return undefined;
    return ref
      .slice(2)
      .split("/")
      .map((p) => safeDecode(p).replace(/~1/g, "/").replace(/~0/g, "~"))
      .reduce<unknown>((v, k) => ((isObject(v) || Array.isArray(v)) && Object.hasOwn(v, k) ? (v as Json)[k] : undefined), spec);
  };
  /** Follows $ref chains of parameters, request bodies and responses. */
  const deref = (value: unknown): Json | undefined => {
    let v = value;
    for (let i = 0; i < 20 && isObject(v) && typeof v.$ref === "string"; i++) {
      const target = resolvePointer(v.$ref);
      if (target === undefined) {
        note(`Reference ${v.$ref} is outside this document or missing; what it describes is left out.`);
        return undefined;
      }
      v = target;
    }
    return isObject(v) ? v : undefined;
  };

  // ----- the Application -----
  let app = graph.application;
  const servers = (list: unknown): string[] =>
    (Array.isArray(list) ? list : [])
      .filter(isObject)
      .map((s) => {
        let url = typeof s.url === "string" ? s.url : "";
        const vars = isObject(s.variables) ? s.variables : {};
        url = url.replace(/\{([^}]+)\}/g, (_, name: string) => {
          const v = vars[name];
          return isObject(v) && v.default !== undefined ? String(v.default) : `{${name}}`;
        });
        return url;
      });
  const rootServers = servers(spec.servers);

  /** The absolute base URL for operations listed under these servers. */
  const baseFor = (list: string[]): string => {
    if (options.baseUrl) return options.baseUrl.replace(/\/+$/, "");
    const url = list[0] ?? "/";
    if (/\{[^}]+\}/.test(url)) throw new ImportError(`the server URL ${url} has variables without defaults: give --base-url`);
    if (/^https?:\/\//i.test(url)) {
      if (!URL.canParse(url)) throw new ImportError(`the server URL ${url} is not a URL: give --base-url`);
      return url.replace(/\/+$/, "");
    }
    const origins = [...new Set(graph.targetScopes.map((s) => (s.baseUrl ? new URL(s.baseUrl).origin : undefined)).filter((o): o is string => !!o))];
    if (origins.length === 1) {
      note(`The spec's server URL "${url}" is relative; it was joined to ${origins[0]}, the only origin in the model.`);
      return `${origins[0]}${url === "/" ? "" : url.replace(/^\/?/, "/").replace(/\/+$/, "")}`;
    }
    throw new ImportError(`the spec's server URL "${url}" is relative: give --base-url (the origin the API is served from)`);
  };
  if (!app) {
    const base = new URL(baseFor(rootServers));
    app = add<Application>({
      $schema: schemaUrl("core/application.json"),
      id: newId("application"),
      name: options.name ?? title ?? base.host,
      ...(options.slug && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(options.slug) ? { slug: options.slug } : {}),
      description: typeof info.description === "string" && info.description.trim() ? info.description.trim() : `Documented by ${sourceRef ?? "an OpenAPI document"}${title ? ` (${title})` : ""}.`,
      ...(typeof info.version === "string" || typeof info.version === "number" ? { extensions: { [OPENAPI_EXTENSION]: { version: String(info.version) } } } : {}),
      provenance: provenance(0.9),
    } as Application);
  }
  const appId = app.id;

  // ----- Shapes -----
  // Without a prototype, so a schema or scheme named "constructor" is found only when the spec has one.
  const lookup = (value: unknown): Json => Object.assign(Object.create(null) as Json, isObject(value) ? value : {});
  const components = isObject(spec.components) ? spec.components : {};
  const componentSchemas = lookup(components.schemas);
  const standalone = new Map<string, ShapeDocument>(); // component name -> Shape document
  const building = new Set<string>();
  const componentName = (ref: string) => (ref.startsWith("#/components/schemas/") ? safeDecode(ref.slice("#/components/schemas/".length)).replace(/~1/g, "/").replace(/~0/g, "~") : undefined);

  /** The standalone Shape for a component schema, created or refreshed once per import. */
  const shapeDocFor = (name: string): ShapeDocument | undefined => {
    const have = standalone.get(name);
    if (have) return have;
    const schema = componentSchemas[name];
    if (schema === undefined) return undefined;
    const found = graph.shapes.find((s) => s.name === name);
    const id = found?.id ?? newId("shape");
    // Register the id before converting, so a schema that refers to itself gets a shapeRef.
    const placeholder = { id, name } as ShapeDocument;
    standalone.set(name, placeholder);
    if (found && found.provenance?.source !== OPENAPI_SOURCE) {
      // A Shape of that name made from traffic or by hand: the spec corroborates it and leaves it as it is.
      corroborate(found);
      standalone.set(name, found);
      return found;
    }
    building.add(name);
    const shape = convert(schema, "ref", 0).shape;
    building.delete(name);
    const doc: ShapeDocument = {
      $schema: schemaUrl("core/shape.json"),
      id,
      applicationRef: appId,
      ...shape,
      name,
      ...(found?.description && !shape.description ? { description: found.description } : {}),
      provenance: found?.provenance ?? provenance(0.8),
    } as ShapeDocument;
    if (found) {
      // Refresh in place: the graph holds this object.
      for (const k of Object.keys(found)) delete (found as unknown as Json)[k];
      Object.assign(found, doc);
    }
    else add(doc);
    const result = found ?? doc;
    standalone.set(name, result);
    return result;
  };

  /** Component schemas that refer to themselves, directly or through others: always a shapeRef, never copied inline. */
  const recursive = new Map<string, boolean>();
  const isRecursive = (name: string): boolean => {
    const known = recursive.get(name);
    if (known !== undefined) return known;
    const reaches = (value: unknown, seen: Set<string>): boolean => {
      if (Array.isArray(value)) return value.some((v) => reaches(v, seen));
      if (!isObject(value)) return false;
      if (typeof value.$ref === "string") {
        const n = componentName(value.$ref);
        if (n === name) return true;
        if (!n || seen.has(n)) return false;
        seen.add(n);
        return reaches(componentSchemas[n], seen);
      }
      return Object.values(value).some((v) => reaches(v, seen));
    };
    const result = reaches(componentSchemas[name], new Set());
    recursive.set(name, result);
    return result;
  };

  const resolving = new Set<string>(); // references outside components.schemas being followed
  /**
   * A Shape position: a reference to a component schema becomes a shapeRef (mode `ref`)
   * or, under extensions where references are not followed, an inline copy (mode `inline`).
   */
  const position = (schema: unknown, mode: "ref" | "inline", depth: number): ShapeRefOrInline & { nullable?: boolean } => {
    if (isObject(schema) && typeof schema.$ref === "string") {
      const name = componentName(schema.$ref);
      const inline = mode === "inline" && depth < INLINE_DEPTH && !(name && (building.has(name) || isRecursive(name)));
      if (name && componentSchemas[name] !== undefined && !inline) {
        const doc = shapeDocFor(name);
        if (doc) return { shapeRef: doc.id };
      }
      if (name && inline && componentSchemas[name] !== undefined) {
        building.add(name);
        const { shape, nullable } = convert(componentSchemas[name], mode, depth + 1);
        building.delete(name);
        return { shape, ...(nullable ? { nullable } : {}) };
      }
      const target = resolvePointer(schema.$ref);
      if (target === undefined) {
        note(`Schema reference ${schema.$ref} is outside this document or missing; it became an opaque Shape.`);
        return { shape: { kind: "opaque" } };
      }
      const ref = schema.$ref;
      if (resolving.has(ref)) {
        note(`Schema ${ref} refers to itself and is not under components.schemas; the inner reference became an opaque Shape.`);
        return { shape: { kind: "opaque" } };
      }
      resolving.add(ref);
      try {
        return position(target, mode, depth + 1);
      } finally {
        resolving.delete(ref);
      }
    }
    const { shape, nullable } = convert(schema, mode, depth);
    return { shape, ...(nullable ? { nullable } : {}) };
  };

  /** A JSON Schema (OpenAPI flavour) as an inline Shape. */
  const convert = (schema: unknown, mode: "ref" | "inline", depth: number): { shape: Shape; nullable: boolean } => {
    if (schema === true || schema === undefined) return { shape: { kind: "opaque" }, nullable: false };
    if (!isObject(schema)) return { shape: { kind: "opaque" }, nullable: false };
    if (typeof schema.$ref === "string") {
      const p = position(schema, "inline", depth);
      return { shape: p.shape ?? { kind: "opaque" }, nullable: !!p.nullable };
    }
    let nullable = schema.nullable === true;
    const common: Partial<Shape> = {};
    if (typeof schema.description === "string" && schema.description.trim()) common.description = schema.description.trim();
    const examples = Array.isArray(schema.examples) ? schema.examples : schema.example !== undefined ? [schema.example] : [];
    if (examples.length) common.examples = examples.slice(0, 5) as Shape["examples"];
    const done = (shape: Shape) => ({ shape: { ...shape, ...common, ...(shape.description ? { description: shape.description } : {}) }, nullable });

    // Combinators.
    if (Array.isArray(schema.allOf)) {
      const parts = schema.allOf.map((s) => convert(s, "inline", depth + 1).shape);
      const objects = parts.filter((p) => p.kind === "json-object");
      if (objects.length && objects.length === parts.filter((p) => p.kind !== "opaque").length) {
        const properties: ChildEntry[] = [];
        for (const o of objects) for (const e of o.properties ?? []) {
          const at = properties.findIndex((x) => x.key === e.key);
          if (at < 0) properties.push(e);
          else if (e.presence === "required") properties[at] = { ...properties[at]!, presence: "required" };
        }
        // The object's own properties, beside allOf.
        const own = schema.properties ? convert({ ...schema, allOf: undefined }, mode, depth).shape.properties ?? [] : [];
        for (const e of own) if (!properties.some((x) => x.key === e.key)) properties.push(e);
        return done({ kind: "json-object", properties, ...(objects.some((o) => o.additionalMembers) ? { additionalMembers: true } : {}) });
      }
      const first = parts.find((p) => p.kind !== "opaque");
      if (first) return done(first);
    }
    for (const key of ["oneOf", "anyOf"] as const) {
      const list = schema[key];
      if (!Array.isArray(list)) continue;
      const alternatives = list.filter((s) => !(isObject(s) && (s.type === "null" || (Array.isArray(s.enum) && s.enum.length === 1 && s.enum[0] === null))));
      if (alternatives.length < list.length) nullable = true;
      if (alternatives.length === 1) {
        const inner = position(alternatives[0], mode, depth + 1);
        if (inner.shapeRef) {
          // A nullable reference: an inline copy, since an inline Shape cannot point elsewhere and stay nullable.
          return done(convert(alternatives[0], "inline", depth + 1).shape);
        }
        return done(inner.shape ?? { kind: "opaque" });
      }
      const shapes = alternatives.map((s) => convert(s, "inline", depth + 1).shape);
      if (shapes.length && shapes.every((s) => s.kind === "json-object")) {
        // One object with the members of every alternative, each optional.
        const properties: ChildEntry[] = [];
        for (const s of shapes) for (const e of s.properties ?? []) if (!properties.some((x) => x.key === e.key)) properties.push({ ...e, presence: "optional" });
        note(`A ${key} of objects became one object whose members are all optional.`);
        return done({ kind: "json-object", properties });
      }
      if (shapes.length && shapes.every((s) => s.kind === "enum")) return done({ kind: "enum", values: shapes.flatMap((s) => s.values ?? []) });
      note(`A ${key} of different kinds became an opaque Shape.`);
      return done({ kind: "opaque" });
    }

    if (schema.const !== undefined) return done({ kind: "enum", values: [{ value: schema.const as never }] });
    if (Array.isArray(schema.enum)) {
      const values = schema.enum.filter((v) => v !== null);
      if (values.length < schema.enum.length) nullable = true;
      if (values.length) return done({ kind: "enum", values: values.map((value) => ({ value: value as never })) });
    }

    let types = Array.isArray(schema.type) ? (schema.type as unknown[]).filter((t): t is string => typeof t === "string") : typeof schema.type === "string" ? [schema.type] : [];
    if (types.includes("null") && types.length > 1) nullable = true;
    types = types.filter((t) => t !== "null" || types.length === 1);
    if (!types.length) {
      if (isObject(schema.properties) || schema.additionalProperties !== undefined) types = ["object"];
      else if (schema.items !== undefined) types = ["array"];
    }
    if (types.length > 1) {
      note("A schema with several types became an opaque Shape.");
      return done({ kind: "opaque" });
    }
    const format = typeof schema.format === "string" ? schema.format : undefined;
    const num = (k: string) => (typeof schema[k] === "number" ? { [k]: schema[k] as number } : {});
    switch (types[0]) {
      case "string": {
        if (format === "uuid") return done({ kind: "uuid" });
        if (format === "date-time") return done({ kind: "datetime" });
        if (format === "date") return done({ kind: "datetime", precision: "date" });
        if (format === "binary") return done({ kind: "binary" });
        return done({
          kind: "string",
          ...(format && format !== "password" ? { format } : {}),
          ...(typeof schema.pattern === "string" ? { pattern: schema.pattern } : {}),
          ...num("minLength"),
          ...num("maxLength"),
          ...(format === "password" || schema.writeOnly === true ? { tracking: "secret" as const } : {}),
        });
      }
      case "integer":
        return done({ kind: "integer", ...(Number.isInteger(schema.minimum) ? num("minimum") : {}), ...(Number.isInteger(schema.maximum) ? num("maximum") : {}) });
      case "number":
        return done({ kind: "number", ...num("minimum"), ...num("maximum") });
      case "boolean":
        return done({ kind: "boolean" });
      case "null":
        return done({ kind: "null" });
      case "array": {
        const items = schema.items === undefined ? { shape: { kind: "opaque" } } : position(schema.items, mode, depth + 1);
        const { nullable: _n, ...ref } = items;
        return done({ kind: "json-array", items: ref, ...num("minItems"), ...num("maxItems") });
      }
      case "object": {
        const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
        const properties: ChildEntry[] = Object.entries(isObject(schema.properties) ? schema.properties : {}).map(([key, s]) => {
          const { nullable: n, ...ref } = position(s, mode, depth + 1);
          const description = isObject(s) && typeof s.description === "string" && s.description.trim() && ref.shapeRef ? s.description.trim() : undefined;
          // WASMS has one presence: a required member that may be null is nullable; an optional one stays optional.
          return { key, ...ref, presence: required.has(key) ? (n ? "nullable" : "required") : "optional", ...(description ? { description } : {}) };
        });
        const open = schema.additionalProperties === true || isObject(schema.additionalProperties);
        return done({ kind: "json-object", properties, ...(open ? { additionalMembers: true } : {}) });
      }
      default:
        return done({ kind: "opaque" });
    }
  };

  // ----- Auth Schemes -----
  const securitySchemes = lookup(components.securitySchemes);
  const schemeIds = new Map<string, string>(); // spec scheme name -> Auth Scheme id
  const documents401 = new Set<string>(); // spec scheme names whose operations document a 401
  const schemeFor = (name: string): string | undefined => {
    if (schemeIds.has(name)) return schemeIds.get(name);
    const s = deref(securitySchemes[name]);
    if (!s) {
      note(`Security scheme "${name}" is not defined in components.securitySchemes.`);
      return undefined;
    }
    let type: string;
    let identifier: NonNullable<AuthScheme["sessionIdentifiers"]>[number] | undefined;
    let oauth2: AuthScheme["oauth2"] | undefined;
    const scheme = typeof s.scheme === "string" ? s.scheme.toLowerCase() : "";
    if (s.type === "http" && scheme === "bearer") [type, identifier] = ["bearer-token", { location: "header", name: "Authorization", valuePrefix: "Bearer " }];
    else if (s.type === "http" && scheme === "basic") [type, identifier] = ["basic", { location: "header", name: "Authorization", valuePrefix: "Basic " }];
    else if (s.type === "http" && scheme === "digest") [type, identifier] = ["digest", { location: "header", name: "Authorization", valuePrefix: "Digest " }];
    else if (s.type === "apiKey" && typeof s.name === "string" && (s.in === "header" || s.in === "query" || s.in === "cookie"))
      [type, identifier] = [s.in === "cookie" ? "session-cookie" : "api-key", { location: s.in, name: s.name }];
    else if (s.type === "oauth2" || s.type === "openIdConnect") {
      type = s.type === "oauth2" ? "oauth2" : "oidc";
      identifier = { location: "header", name: "Authorization", valuePrefix: "Bearer " };
      const flows = isObject(s.flows) ? s.flows : {};
      const grant: Record<string, string> = { authorizationCode: "authorization_code", clientCredentials: "client_credentials", password: "password", implicit: "implicit" };
      const flowList = Object.entries(flows).filter(([, f]) => isObject(f)) as Array<[string, Json]>;
      const url = (key: string) => flowList.map(([, f]) => f[key]).find((u): u is string => typeof u === "string" && /^https?:\/\//.test(u));
      const tokenEndpoint = url("tokenUrl");
      const authorizationEndpoint = url("authorizationUrl");
      const grantTypes = flowList.map(([k]) => grant[k]).filter((g): g is string => !!g);
      const issuer = typeof s.openIdConnectUrl === "string" ? s.openIdConnectUrl.replace(/\/\.well-known\/openid-configuration$/, "") : undefined;
      oauth2 = {
        ...(issuer && /^https?:\/\//.test(issuer) ? { issuer } : {}),
        ...(authorizationEndpoint ? { authorizationEndpoint } : {}),
        ...(tokenEndpoint ? { tokenEndpoint } : {}),
        ...(grantTypes.length ? { grantTypes } : {}),
      } as AuthScheme["oauth2"];
      if (!Object.keys(oauth2 ?? {}).length) oauth2 = undefined;
    } else {
      note(`Security scheme "${name}" (${String(s.type)}${scheme ? ` ${scheme}` : ""}) has no WASMS form and is left out.`);
      schemeIds.set(name, "");
      return undefined;
    }
    const same = graph.authSchemes.find((a) =>
      (a.sessionIdentifiers ?? []).some(
        (i) => i.location === identifier!.location && i.name.toLowerCase() === identifier!.name.toLowerCase() && (i.valuePrefix ?? "").trim().toLowerCase() === (identifier!.valuePrefix ?? "").trim().toLowerCase(),
      ),
    );
    if (same) {
      if (same.provenance?.source !== OPENAPI_SOURCE) corroborate(same);
      schemeIds.set(name, same.id);
      return same.id;
    }
    const doc = add<AuthScheme>({
      $schema: schemaUrl("core/auth-scheme.json"),
      id: newId("authScheme"),
      applicationRef: appId,
      name,
      description: typeof s.description === "string" && s.description.trim() ? s.description.trim() : `Documented in the OpenAPI document as security scheme "${name}".`,
      type,
      sessionIdentifiers: [identifier!],
      ...(oauth2 ? { oauth2 } : {}),
      provenance: provenance(0.8),
    } as AuthScheme);
    schemeIds.set(name, doc.id);
    return doc.id;
  };
  /**
   * Security requirements as alternatives of Auth Scheme ids; an empty alternative means anonymous access.
   * An alternative whose schemes all have no WASMS form is left out rather than made empty, and
   * the result is undefined (not known) when that leaves none.
   */
  const securityOf = (requirements: unknown): string[][] | undefined => {
    if (!Array.isArray(requirements)) return undefined;
    const given = requirements.filter(isObject);
    const kept = given.map((r) => ({ open: !Object.keys(r).length, ids: Object.keys(r).map(schemeFor).filter((id): id is string => !!id) })).filter((r) => r.open || r.ids.length);
    if (given.length && !kept.length) note("Operations whose security schemes all have no WASMS form are imported without a security requirement; they are not anonymous.");
    return given.length && !kept.length ? undefined : kept.map((r) => r.ids);
  };
  const rootSecurity = securityOf(spec.security);

  // ----- Target Scopes and Interfaces -----
  const scopeFor = (url: string, base: string): TargetScope => {
    const covering = graph.targetScopes.filter((s) => scopeCovers(s, url)).sort((a, b) => (b.baseUrl?.length ?? 0) - (a.baseUrl?.length ?? 0))[0];
    if (covering) return covering;
    const b = new URL(base);
    const ip = /^\d{1,3}(\.\d{1,3}){3}$/.test(b.hostname) || b.hostname.startsWith("[");
    return add<TargetScope>({
      $schema: schemaUrl("core/target-scope.json"),
      id: newId("targetScope"),
      applicationRef: appId,
      name: `${b.host}${b.pathname === "/" ? "" : b.pathname}`,
      description: `Requests under ${base}, documented by ${sourceRef ?? "an OpenAPI document"}.`,
      urlRegex: `^${escapeRegex(base)}(?:[/?#]|$)`,
      baseUrl: base,
      ...(ip ? { ipAddress: b.hostname.replace(/^\[|\]$/g, "") } : { hostname: b.hostname }),
      ...(b.port ? { port: Number(b.port) } : {}),
      scheme: b.protocol === "https:" ? "https" : "http",
      tls: b.protocol === "https:",
      provenance: provenance(0.9),
    });
  };
  const interfaceFor = (scope: TargetScope): Interface => {
    const found = graph.interfacesOn(scope.id).find((i) => i.protocol === "rest");
    if (found) {
      corroborate(found);
      return found;
    }
    return add<Interface>({
      $schema: schemaUrl("core/interface.json"),
      id: newId("interface"),
      applicationRef: appId,
      targetScopeRef: scope.id,
      name: title ? `${title} at ${scope.name}` : `HTTP API at ${scope.name}`,
      description: `The HTTP API under ${scope.baseUrl ?? scope.name}, documented by ${sourceRef ?? "an OpenAPI document"}.`,
      protocol: "rest",
      provenance: provenance(0.8),
    });
  };

  // ----- operations -----
  const paths = isObject(spec.paths) ? spec.paths : {};
  if (isObject(spec.webhooks) && Object.keys(spec.webhooks).length) note(`${Object.keys(spec.webhooks).length} webhook(s) are requests the API sends, not receives, and are left out.`);
  const seen = new Set<string>(); // Interaction ids written by this import
  for (const [rawPath, rawItem] of Object.entries(paths)) {
    const item = deref(rawItem);
    if (!item) continue;
    const pathServers = servers(item.servers);
    const pathParams = Array.isArray(item.parameters) ? item.parameters : [];
    for (const method of METHODS) {
      const op = item[method];
      if (!isObject(op)) continue;
      report.operations++;
      const opServers = servers(op.servers);
      const base = baseFor(opServers.length ? opServers : pathServers.length ? pathServers : rootServers);
      const full = `${base}${rawPath.startsWith("/") ? rawPath : `/${rawPath}`}`;
      const scope = scopeFor(full, base);
      const scopePath = scope.baseUrl ? new URL(scope.baseUrl).pathname.replace(/\/$/, "") : "";
      const fullPath = new URL(base).pathname.replace(/\/$/, "") + (rawPath.startsWith("/") ? rawPath : `/${rawPath}`);
      const template = (scopePath && fullPath.startsWith(scopePath) ? fullPath.slice(scopePath.length) : fullPath) || "/";
      const METHOD = method.toUpperCase();

      // Parameters: the operation's override the path item's of the same name and location.
      const parameters: HttpParameter[] = [];
      const declared = [...pathParams, ...(Array.isArray(op.parameters) ? op.parameters : [])].map(deref).filter((p): p is Json => !!p);
      const byKey = new Map<string, Json>();
      for (const p of declared) if (typeof p.name === "string" && typeof p.in === "string") byKey.set(`${p.in}|${p.in === "header" ? p.name.toLowerCase() : p.name}`, p);
      for (const p of byKey.values()) {
        const where = p.in as HttpParameter["in"];
        if (!["path", "query", "header", "cookie"].includes(where)) continue;
        if (where === "header" && RESERVED_HEADERS.has((p.name as string).toLowerCase())) continue;
        const schema = p.schema ?? (isObject(p.content) ? (p.content[preferredMedia(p.content)!] as Json | undefined)?.schema : undefined);
        const { nullable, ...ref } = position(schema, "ref", 0);
        parameters.push({
          name: p.name as string,
          in: where,
          presence: where === "path" ? "required" : p.required === true ? (nullable ? "nullable" : "required") : "optional",
          ...ref,
          ...(typeof p.description === "string" && p.description.trim() ? { description: p.description.trim() } : {}),
        } as HttpParameter);
      }

      // The request body: one media type, its top-level members as body parameters.
      const body = deref(op.requestBody);
      let requestContentType: string | undefined;
      const otherRequestTypes: string[] = [];
      if (body && isObject(body.content)) {
        const media = preferredMedia(body.content);
        if (media) {
          otherRequestTypes.push(...Object.keys(body.content).filter((t) => t !== media));
          const schemaAt = (body.content[media] as Json | undefined)?.schema;
          const resolved = deref(schemaAt);
          const shape = resolved && convert(resolved, "ref", 0).shape;
          requestContentType = normalizeContentType(media);
          if (!requestContentType && schemaAt !== undefined) {
            // A range such as */* or image/*: body parameters need one media type.
            requestContentType = shape?.kind === "json-object" || shape?.kind === "json-array" ? "application/json" : "application/octet-stream";
            otherRequestTypes.push(media);
            note(`A request body documented as ${media} is modelled as ${requestContentType}.`);
          }
          const pointerish = requestContentType === "application/json" || /\+json$/.test(requestContentType ?? "");
          if (shape?.kind === "json-object" && shape.properties?.length) {
            for (const e of shape.properties) {
              const { key, presence, description, ...ref } = e;
              parameters.push({
                name: key,
                in: "body",
                bodyPath: pointerish ? `/${key.replace(/~/g, "~0").replace(/\//g, "~1")}` : key,
                presence: body.required !== true && presence === "required" ? "optional" : (presence ?? "optional"),
                ...ref,
                ...(description ? { description } : {}),
              } as HttpParameter);
            }
          } else if (schemaAt !== undefined) {
            const { nullable: _n, ...ref } = position(schemaAt, "ref", 0);
            // No bodyPath: the whole body.
            parameters.push({ name: "body", in: "body", presence: body.required === true ? "required" : "optional", ...ref } as HttpParameter);
          }
        }
      }

      // Documented responses, kept for export; the first success gives the response content type.
      const responses: DocumentedResponse[] = [];
      let responseContentType: string | undefined;
      for (const [status, raw] of Object.entries(isObject(op.responses) ? op.responses : {})) {
        const r = deref(raw);
        if (!r) continue;
        const media = preferredMedia(r.content);
        const schema = media ? (r.content as Json)[media] && ((r.content as Json)[media] as Json).schema : undefined;
        const bodyRef = schema !== undefined ? position(schema, "inline", 0) : undefined;
        const { nullable: _n, ...bodyShape } = bodyRef ?? {};
        responses.push({
          status,
          ...(typeof r.description === "string" && r.description.trim() ? { description: r.description.trim() } : {}),
          ...(media ? { contentType: normalizeContentType(media) ?? media } : {}),
          ...(bodyRef ? { body: bodyShape } : {}),
        });
        if (!responseContentType && /^2/.test(status) && media) responseContentType = normalizeContentType(media);
      }

      const security = Array.isArray(op.security) ? securityOf(op.security) : rootSecurity;
      if (responses.some((r) => r.status === "401")) for (const req of Array.isArray(op.security ?? spec.security) ? ((op.security ?? spec.security) as unknown[]) : []) if (isObject(req)) for (const k of Object.keys(req)) documents401.add(k);
      const iface = interfaceFor(scope);
      for (const id of new Set((security ?? []).flat())) if (!(iface.authSchemeRefs ?? []).includes(id)) iface.authSchemeRefs = [...(iface.authSchemeRefs ?? []), id];

      const operationId = typeof op.operationId === "string" && op.operationId.trim() ? op.operationId.trim() : undefined;
      const summary = typeof op.summary === "string" && op.summary.trim() ? op.summary.trim() : undefined;
      const description = typeof op.description === "string" && op.description.trim() ? op.description.trim() : summary;
      const extension: OpenApiExtension = {
        ...(responses.length ? { responses } : {}),
        ...(security ? { security } : {}),
        ...(otherRequestTypes.length ? { otherRequestTypes } : {}),
        ...(op.deprecated === true ? { deprecated: true } : {}),
      };
      const representation = {
        method: METHOD,
        path: template,
        ...(requestContentType ? { requestContentType } : {}),
        ...(responseContentType ? { responseContentType } : {}),
        ...(parameters.length ? { parameters } : {}),
        ...(operationId ? { operationId } : {}),
      } as Interaction["representation"];
      const group = Array.isArray(op.tags) && typeof op.tags[0] === "string" ? op.tags[0] : undefined;
      if (otherRequestTypes.length) note(`Operations that accept several request media types are modelled with one (JSON first); the others are listed under extensions["${OPENAPI_EXTENSION}"].otherRequestTypes.`);

      // An Interaction with the same signature on this Target Scope: from traffic, by hand, or an earlier import of a spec.
      const signature = interactionSignature({ protocol: "rest", representation });
      const match = graph
        .interfacesOn(scope.id)
        .flatMap((i) => graph.interactionsOf(i.id))
        .find((i) => i.protocol === "rest" && !seen.has(i.id) && interactionSignature(i) === signature);
      if (match && match.provenance?.source === OPENAPI_SOURCE) {
        // From an earlier import of a spec: the spec is the authority, so its description replaces the old one.
        match.name = summary ?? `${METHOD} ${fullPath}`;
        if (description) match.description = description;
        else delete match.description;
        match.representation = representation;
        match.safety ??= safetyForMethod(METHOD);
        if (group) match.group = group;
        match.extensions = { ...match.extensions, [OPENAPI_EXTENSION]: extension };
        if (!Object.keys(extension).length) delete (match.extensions as Json)[OPENAPI_EXTENSION];
        if (match.extensions && !Object.keys(match.extensions).length) delete match.extensions;
        seen.add(match.id);
        continue;
      }
      if (match) {
        // Seen in traffic or written by hand: the spec adds what the model lacks and corroborates it.
        report.matched++;
        const rep = match.representation as { parameters?: HttpParameter[]; operationId?: string; responseContentType?: string; requestContentType?: string };
        if (!match.description && description) match.description = description;
        if (!rep.operationId && operationId) rep.operationId = operationId;
        if (!rep.responseContentType && responseContentType) rep.responseContentType = responseContentType;
        if (!match.group && group) match.group = group;
        const have = rep.parameters ?? [];
        for (const p of parameters) {
          if (p.in === "path") continue; // the template keeps its own names
          // One body is described whole or by its members, not both: the model's way stays.
          if (p.in === "body" && have.some((q) => q.in === "body" && !q.bodyPath !== !p.bodyPath)) continue;
          const same = have.find((q) => q.in === p.in && q.name.toLowerCase() === p.name.toLowerCase());
          if (!same) have.push(p);
          else if (!same.description && p.description) same.description = p.description;
        }
        if (have.length) rep.parameters = have;
        if (have.some((p) => p.in === "body") && !rep.requestContentType && requestContentType) rep.requestContentType = requestContentType;
        if (Object.keys(extension).length) match.extensions = { ...match.extensions, [OPENAPI_EXTENSION]: extension };
        corroborate(match);
        seen.add(match.id);
        continue;
      }
      const created = add<Interaction>({
        $schema: schemaUrl("core/interaction.json"),
        id: newId("interaction"),
        interfaceRef: iface.id,
        name: summary ?? `${METHOD} ${fullPath}`,
        ...(description ? { description } : {}),
        protocol: "rest",
        representation,
        safety: safetyForMethod(METHOD),
        ...(group ? { group } : {}),
        ...(Object.keys(extension).length ? { extensions: { [OPENAPI_EXTENSION]: extension } } : {}),
        provenance: provenance(0.8),
      } as Interaction);
      seen.add(created.id);
    }
  }
  // A scheme whose operations document a 401 gets that as its unauthenticated signature.
  for (const name of documents401) {
    const id = schemeIds.get(name);
    const scheme = id ? (graph.get(id) as AuthScheme | undefined) : undefined;
    if (scheme && scheme.provenance?.source === OPENAPI_SOURCE && !scheme.unauthenticatedSignature) scheme.unauthenticatedSignature = [{ condition: "$statusCode == 401" }];
  }

  // What an Interaction does, where a path parameter's Entity says so (infer-operation.ts).
  const does = operationsNote(inferOperations(graph));
  if (does) note(does);

  // ----- what changed -----
  const documents: WasmsDocument[] = [];
  for (const [id, { doc }] of graph.documents) {
    const type = typeName(doc);
    if (!before.has(id)) {
      documents.push(doc);
      count(report.created, type);
    } else if (canonicalJson(doc) !== before.get(id)) {
      documents.push(doc);
      count(report.updated, type);
    }
  }
  return { documents, report };
}

function typeName(doc: WasmsDocument): string {
  const schema = (doc as { $schema?: string }).$schema ?? "";
  return schema.slice(schema.lastIndexOf("/") + 1).replace(/\.json$/, "");
}
