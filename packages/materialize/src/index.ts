// Engine-neutral request materialisation (docs/materialization.md).
//
// Turns one Interaction (optionally an Observation of it and a State) into a
// request template: the request as it would be sent with the base values, plus
// one slot per value the spec describes. Each slot says where the value sits
// (a locator chain from the wire inward), where its base value came from, what
// must still be supplied at run time, and whether it may be used as an
// insertion point. It never sends traffic and never resolves secrets.
import {
  KNOWN_XML_PREFIXES,
  SOAP_NAMESPACES,
  canonicalJson,
  expressionsIn,
  isCompleteDiscriminator,
  isOutbound,
  protocolInfo,
  transportOf,
  renderTemplate,
  withGraphqlArguments,
  type AuthScheme,
  type ComputedValue,
  type Discriminator,
  type DocumentRepresentation,
  type Graph,
  type GraphqlRepresentation,
  type HttpParameter,
  type Input,
  type InsertionHints,
  type Interaction,
  type JsonValue,
  type Observation,
  type ParameterDefault,
  type Presence,
  type RestRepresentation,
  type SentArgument,
  type Shape,
  type SoapRepresentation,
  type State,
  type Variable,
  type ExpressionScope,
} from "@wasms/core";

export { MAPPING_RULES, addressOf, checkMapping, describeMapping, type MappingProblem, type MappingReport, type MappingRule } from "./mapping.js";
export { hasBrokenLines, openSlots, toCurl, toRawRequest, type RawRequestOptions } from "./render.js";

export const TEMPLATE_FORMAT = "wasms-request-template/1";

// ----- output -----

/** One step from the wire inward. The first step finds the value in the HTTP message; later steps decode it. */
export type LocatorStep =
  | { in: "path"; name: string }
  | { in: "query"; name: string }
  | { in: "header"; name: string }
  | { in: "cookie"; name: string }
  | { in: "body" }
  | { decode: "json"; pointer: string }
  | { decode: "form"; name: string }
  | { decode: "multipart"; name: string }
  | { decode: "xml"; path: string }
  | { decode: "graphql-argument"; fieldPath: string; argument: string; valuePath?: string }
  | { decode: "jwt-claim"; name: string }
  | { decode: string; settings?: Record<string, unknown> };

export type ValueKind =
  | "literal"
  | "expression"
  | "role-relative"
  | "shape-example"
  | "supplied"
  | "computed"
  | "generated"
  | "external"
  | "fuzz"
  | "session"
  | "in-document"
  | "missing";

export interface SlotValue {
  kind: ValueKind;
  /** Base value placed in the request, when known. */
  value?: JsonValue;
  /** For expression: the template to resolve at run time. */
  expression?: string;
  /** Expressions that must be resolved at run time. */
  needs?: string[];
  computed?: ComputedValue;
  /** For computed values: true when an argument reads $request, so it must be computed after insertion. */
  afterInsertion?: boolean;
  generated?: { strategy?: string; notes?: string };
  external?: { prompt?: string };
  fuzz?: { payloadSet?: string; notes?: string };
  /** For missing: why the value that an input names was not found. */
  reason?: string;
  /** For role-relative values: every value that qualified, in graph order, when more than one did. value is the first. */
  candidates?: JsonValue[];
  /** True when the value is the parameter's `default`, not one an Observation recorded. */
  fromDefault?: true;
}

export interface Slot {
  /** Unique within the template. */
  id: string;
  /** Parameter or Input name as the spec writes it. */
  parameter: string;
  origin: "state" | "observation" | "parameter" | "child";
  /** For child slots: the id of the slot this one is inside. */
  parentId?: string;
  locator: LocatorStep[];
  value: SlotValue;
  /** False for session values, State inputs and doNotFuzz parameters. */
  insertable: boolean;
  presence?: Presence;
  shapeRef?: string;
  kind?: string;
  semantic?: string;
  entityRef?: string;
  hints?: InsertionHints;
}

export interface SessionPlan {
  stateRef: string;
  principalRef?: string;
  authSchemeRef?: string;
  authSchemeType?: string;
  establishedBy?: State["establishedBy"];
  refreshWorkflowRef?: string;
  expiresAfterSeconds?: number;
  identifiers: NonNullable<AuthScheme["sessionIdentifiers"]>;
  companionTokens: NonNullable<AuthScheme["companionTokens"]>;
  /** How the application rejects forged requests, so a runner can tell such a refusal from a denial. */
  csrf?: AuthScheme["csrf"];
  sessionCheck?: AuthScheme["sessionCheck"];
  unauthenticatedSignature?: AuthScheme["unauthenticatedSignature"];
  loggedOutSignature?: NonNullable<State["session"]>["loggedOutSignature"];
}

export interface Diagnostic {
  code:
    | "unknown-id"
    | "missing-base-url"
    | "unsupported-protocol"
    | "unsupported-transport"
    | "outbound"
    | "no-default"
    | "unsupported-content-type"
    | "unknown-parameter"
    | "unknown-location"
    | "discriminator-not-applied"
    | "unknown-xml-prefix"
    | "graphql-argument-not-applied"
    | "persisted-query-without-hash"
    | "depth-limit";
  message: string;
  target?: string;
}

/** The address of a request that couldn't be built. It isn't an HTTP address, so sending it fails. */
export const NOT_MATERIALISED = "about:invalid#not-materialised";

export interface RequestTemplate {
  format: typeof TEMPLATE_FORMAT;
  source: {
    interactionRef: string;
    /**
     * Where the parameter values come from. `observation`: an Observation's inputs, a request that was seen.
     * `defaults`: no Observation was given, so the parameters' `default` values; nothing says that this request works.
     */
    basis: "observation" | "defaults";
    observationRef?: string;
    stateRef?: string;
    targetScopeRef?: string;
    protocol: string;
    safety?: string;
  };
  /**
   * False when there is no request to send: the Interaction is outbound, or its protocol or transport isn't materialised.
   * `request` is then a stand-in with the address NOT_MATERIALISED, which no client can send. A diagnostic says why.
   */
  sendable: boolean;
  request: {
    method: string;
    url: string;
    headers: Array<{ name: string; value: string }>;
    body?: { contentType?: string; text: string };
  };
  slots: Slot[];
  session?: SessionPlan;
  diagnostics: Diagnostic[];
}

export interface MaterializeOptions {
  interactionId: string;
  observationId?: string;
  stateId?: string;
  /** Values by parameter or Input name; override everything else. */
  values?: Record<string, JsonValue>;
  /** Scope for expressions that can be resolved now (never secrets: leave those to run time). */
  scope?: ExpressionScope;
  /** Expand structured Shapes into child slots (default true). */
  children?: boolean;
  /** Text for a value that is not known yet. Without one, or for undefined, the text is the expression or `${parameter}`. */
  placeholder?: (slot: Slot) => string | undefined;
}

// ----- helpers -----

const text = (v: JsonValue): string => (typeof v === "string" ? v : canonicalJson(v));
const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const pointerToken = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");
const placeholder = (name: string) => `\${${name}}`;

function setPointer(root: Record<string, JsonValue>, pointer: string, value: JsonValue) {
  const parts = pointer.replace(/^\//, "").split("/").filter(Boolean).map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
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

/** Minimal XML tree for building SOAP envelopes. */
interface XmlNode {
  name: string;
  children: XmlNode[];
  /** Attributes in insertion order, keyed by qualified name (without the leading @). */
  attributes: [string, string][];
  text?: string;
}

/** Gives an element a value: text, nothing (`xsi:nil`), or an object of "@attribute", "#text" and child elements. */
function xmlSet(node: XmlNode, value: JsonValue) {
  if (value === null) node.attributes.push(["xsi:nil", "true"]);
  else if (typeof value !== "object" || Array.isArray(value)) node.text = text(value);
  else for (const [key, v] of Object.entries(value)) key === "#text" ? (node.text = text(v)) : xmlInsert(node, key, v, Array.isArray(v));
}

/**
 * Sets the element at a path, or an attribute when the last step is `@name`. With `repeat`, a list becomes one element
 * for each of its values.
 */
function xmlInsert(root: XmlNode, path: string, value: JsonValue, repeat = false) {
  const steps = path.split("/").filter(Boolean);
  const last = steps.at(-1);
  if (last?.startsWith("@") || last === undefined) {
    const cursor = steps.slice(0, -1).reduce(childOf, root);
    if (last === undefined) root.text = text(value);
    else setAttribute(cursor, last.slice(1), text(value));
    return;
  }
  const parent = steps.slice(0, -1).reduce(childOf, root);
  if (!repeat || !Array.isArray(value)) return xmlSet(childOf(parent, last), value);
  for (const v of value) {
    const node: XmlNode = { name: last, children: [], attributes: [] };
    parent.children.push(node);
    xmlSet(node, v);
  }
}

function childOf(parent: XmlNode, name: string): XmlNode {
  let next = parent.children.find((c) => c.name === name);
  if (!next) parent.children.push((next = { name, children: [], attributes: [] }));
  return next;
}

function setAttribute(node: XmlNode, name: string, value: string) {
  const existing = node.attributes.find(([n]) => n === name);
  if (existing) existing[1] = value;
  else node.attributes.push([name, value]);
}

function xmlWrite(node: XmlNode, indent: string, extraAttrs = ""): string {
  const attrs = node.attributes.map(([n, v]) => ` ${n}="${escapeXml(v)}"`).join("") + extraAttrs;
  const open = `${indent}<${node.name}${attrs}>`;
  if (!node.children.length) return `${open}${escapeXml(node.text ?? "")}</${node.name}>`;
  const inner = [...(node.text !== undefined ? [`${indent}  ${escapeXml(node.text)}`] : []), ...node.children.map((c) => xmlWrite(c, `${indent}  `))];
  return [open, ...inner, `${indent}</${node.name}>`].join("\n");
}

function prefixesIn(node: XmlNode, out = new Set<string>()): Set<string> {
  for (const name of [node.name, ...node.attributes.map(([n]) => n)]) {
    const i = name.indexOf(":");
    if (i > 0 && name.slice(0, i) !== "xmlns") out.add(name.slice(0, i));
  }
  node.children.forEach((c) => prefixesIn(c, out));
  return out;
}

// ----- materialisation -----

interface Context {
  graph: Graph;
  options: Omit<MaterializeOptions, "interactionId">;
  interaction: Interaction;
  observation?: Observation;
  state?: State;
  slots: Slot[];
  diagnostics: Diagnostic[];
}

/**
 * The value of a parameter that no Observation input supplies. With an Observation it has none: the
 * Observation says what was sent. Without one it is the parameter's `default`.
 */
function parameterValue(ctx: Context, p: { name: string; default?: ParameterDefault; shapeRef?: string; entityRef?: string }): SlotValue {
  if (ctx.observation || !p.default) return resolveValue(ctx, {}, p.name);
  const value = resolveValue(ctx, p.default, p.name, 0, { ref: p.shapeRef, entity: p.entityRef });
  return value.kind === "supplied" ? value : { ...value, fromDefault: true };
}

/** Base value and its kind for a value source. */
function resolveValue(ctx: Context, source: Input | Variable | ParameterDefault, name: string, depth = 0, shape?: { ref?: string; entity?: string }): SlotValue {
  const supplied = ctx.options.values?.[name];
  if (supplied !== undefined) return { kind: "supplied", value: supplied };
  if (source.literal !== undefined) return { kind: "literal", value: source.literal as JsonValue };
  if (source.expression !== undefined) {
    const { value, unresolved } = renderTemplate(source.expression, ctx.options.scope ?? {});
    if (!unresolved.length && value !== undefined) return { kind: "literal", value: value as JsonValue };
    return { kind: "expression", expression: source.expression, needs: unresolved.map((e) => e.source) };
  }
  if ("variable" in source && source.variable !== undefined) {
    const variable = ctx.observation?.variables?.find((v) => v.name === source.variable);
    const suppliedVar = ctx.options.values?.[source.variable];
    if (suppliedVar !== undefined) return { kind: "supplied", value: suppliedVar };
    if (!variable) return { kind: "missing", reason: `Variable ${source.variable} is not declared on the Observation.` };
    if (depth > 4) return { kind: "missing", reason: `Variable ${source.variable} is nested too deeply.` };
    return resolveValue(ctx, variable, variable.name, depth + 1, shape);
  }
  if (source.roleRelative) {
    const rr = source.roleRelative;
    const entityRef = rr.entityRef ?? shape?.entity;
    const shapeRef = rr.shapeRef ?? shape?.ref;
    if (!entityRef && !shapeRef) return { kind: "missing", reason: `Nothing says which value of a Principal ${name} is (ownership: ${rr.ownership}).` };
    const self = ctx.state?.principalRef;
    const found: JsonValue[] = [];
    for (const p of ctx.graph.principals) {
      if (rr.ownership === "self" ? p.id !== self : rr.ownership === "other" ? p.id === self : false) continue;
      for (const owned of p.owns ?? []) {
        if (entityRef && owned.entityRef !== entityRef) continue;
        if (shapeRef && (entityRef ? owned.shapeRef && owned.shapeRef !== shapeRef : owned.shapeRef !== shapeRef)) continue;
        const v = owned.literal as JsonValue | undefined;
        if (v !== undefined && !found.some((f) => canonicalJson(f) === canonicalJson(v))) found.push(v);
      }
    }
    if (!found.length) return { kind: "missing", reason: `No Principal owns a value for ${name} (ownership: ${rr.ownership}).` };
    return { kind: "role-relative", value: found[0]!, ...(found.length > 1 ? { candidates: found } : {}) };
  }
  if (source.computed) {
    const reads = Object.values(source.computed.args ?? {}).some((a) => "expression" in a && /\$request\b/.test(a.expression));
    return { kind: "computed", computed: source.computed, afterInsertion: reads };
  }
  if (source.generated) return { kind: "generated", generated: source.generated };
  if ("external" in source && source.external) return { kind: "external", external: source.external };
  if ("fuzz" in source && source.fuzz) return { kind: "fuzz", fuzz: source.fuzz };
  return { kind: "missing" };
}

function shapeOf(ctx: Context, ref: { shapeRef?: string; shape?: Shape }): Shape | undefined {
  if (ref.shape) return ref.shape;
  return ref.shapeRef ? (ctx.graph.get(ref.shapeRef) as Shape | undefined) : undefined;
}

/** Locator steps for a Shape's encodings (wire inward) followed by its structure. */
function encodingSteps(shape: Shape | undefined): LocatorStep[] {
  return (shape?.encodings ?? []).map((e) => (typeof e === "string" ? { decode: e } : { decode: e.encoding, ...(e.settings ? { settings: e.settings } : {}) }));
}

/** Add child slots for structured Shapes (JSON objects and arrays, forms, XML elements, JWT claims). */
function addChildren(ctx: Context, parent: Slot, shape: Shape | undefined, base: JsonValue | undefined, depth: number) {
  if (!shape || ctx.options.children === false) return;
  if (depth > 6) {
    ctx.diagnostics.push({ code: "depth-limit", message: `Shape nesting under ${parent.id} is deeper than 6; children were not expanded.`, target: parent.id });
    return;
  }
  const prefix = parent.locator;
  const structured = !shape.encodings?.length;
  const child = (key: string, entry: { shapeRef?: string; shape?: Shape; presence?: Presence }, step: LocatorStep, value: JsonValue | undefined) => {
    const childShape = shapeOf(ctx, entry);
    const slot: Slot = {
      id: `${parent.id}/${key}`,
      parameter: parent.parameter,
      origin: "child",
      parentId: parent.id,
      locator: [...prefix, step, ...encodingSteps(childShape)],
      value: value !== undefined ? { kind: parent.value.kind === "supplied" ? "supplied" : "literal", value } : { kind: "in-document" },
      insertable: parent.insertable && !childShape?.hints?.doNotFuzz,
      ...(entry.presence ? { presence: entry.presence } : {}),
      ...(entry.shapeRef ? { shapeRef: entry.shapeRef } : {}),
      ...(childShape?.kind ? { kind: childShape.kind } : {}),
      ...(childShape?.semantic ? { semantic: childShape.semantic } : {}),
      ...(childShape?.hints ? { hints: childShape.hints } : {}),
    };
    ctx.slots.push(slot);
    addChildren(ctx, slot, childShape, value, depth + 1);
  };
  const obj = structured && base && typeof base === "object" && !Array.isArray(base) ? (base as Record<string, JsonValue>) : undefined;
  switch (shape.kind) {
    case "json-object":
      for (const p of shape.properties ?? []) child(p.key, p, { decode: "json", pointer: `/${pointerToken(p.key)}` }, obj?.[p.key]);
      break;
    case "json-array":
      if (shape.items) child("0", shape.items, { decode: "json", pointer: "/0" }, structured && Array.isArray(base) ? base[0] : undefined);
      break;
    case "urlencoded-form":
      for (const f of shape.fields ?? []) child(f.key, f, { decode: "form", name: f.key }, obj?.[f.key]);
      break;
    case "multipart-form":
      for (const p of shape.parts ?? []) child(p.key, p, { decode: "multipart", name: p.key }, obj?.[p.key]);
      break;
    case "xml-element":
      for (const c of shape.children ?? []) child(c.key, c, { decode: "xml", path: c.key }, undefined);
      for (const a of shape.attributes ?? []) child(`@${a.key}`, a, { decode: "xml", path: `@${a.key}` }, undefined);
      break;
    case "jwt":
      for (const c of shape.claims ?? []) child(c.name, c, { decode: "jwt-claim", name: c.name }, undefined);
      break;
  }
}

function pushSlot(
  ctx: Context,
  parameter: string,
  origin: Slot["origin"],
  locator: LocatorStep[],
  value: SlotValue,
  meta: { shapeRef?: string; shape?: Shape; presence?: Presence; semantic?: string; entityRef?: string; hints?: InsertionHints },
  session = false,
): Slot {
  const shape = shapeOf(ctx, meta);
  const hints = meta.hints ?? shape?.hints;
  const id = ctx.slots.some((s) => s.id === parameter) ? `${origin}:${parameter}` : parameter;
  const slot: Slot = {
    id,
    parameter,
    origin,
    locator: [...locator, ...encodingSteps(shape)],
    value: session && value.kind === "expression" ? { ...value, kind: "session" } : value,
    insertable: !session && origin !== "state" && !hints?.doNotFuzz,
    ...(meta.presence ? { presence: meta.presence } : {}),
    ...(meta.shapeRef ? { shapeRef: meta.shapeRef } : {}),
    ...(shape?.kind ? { kind: shape.kind } : {}),
    ...((meta.semantic ?? shape?.semantic) ? { semantic: meta.semantic ?? shape?.semantic } : {}),
    ...(meta.entityRef ? { entityRef: meta.entityRef } : {}),
    ...(hints ? { hints } : {}),
  };
  ctx.slots.push(slot);
  addChildren(ctx, slot, shape, slot.value.value, 0);
  return slot;
}

/** Placeholder text for a slot whose value is not known yet. */
function wireText(ctx: Context, slot: Slot): string | undefined {
  const { kind, value, expression, needs, reason } = slot.value;
  if (value !== undefined) return text(value);
  if (kind === "missing" && slot.presence !== "required" && !reason) return undefined;
  const own = ctx.options.placeholder?.(slot);
  if (own !== undefined) return own;
  if (expression === undefined) return placeholder(slot.parameter);
  // The parts that are known already are filled in.
  if (needs!.length < expressionsIn(expression).length) return String(renderTemplate(expression, ctx.options.scope ?? {}).value);
  return expression;
}

/** The value a slot puts in the request: its own, which may be null, or else placeholder text. */
const sentValue = (ctx: Context, slot: Slot): JsonValue | undefined => (slot.value.value !== undefined ? slot.value.value : wireText(ctx, slot));

function isSessionInput(scheme: AuthScheme | undefined, location: string | undefined, name: string): boolean {
  if (!scheme) return false;
  const lower = name.toLowerCase();
  return (
    (scheme.sessionIdentifiers ?? []).some((s) => s.location === location && s.name.toLowerCase() === lower) ||
    (scheme.companionTokens ?? []).some((t) => [t.sendAs, ...(t.alsoAcceptedAs ?? [])].some((p) => p.location === location && p.name.toLowerCase() === lower))
  );
}

// ----- HTTP (rest, document) -----

interface HttpPart {
  slot: Slot;
  location: "path" | "query" | "header" | "cookie" | "body" | "soap-header" | "soap-body";
  name: string;
  bodyPath?: string;
  /** A list is sent as the same name once for each of its values. */
  repeatable?: boolean;
}

/**
 * Gives the request the value that tells its Interaction apart from others at the
 * same address: in the slot of its parameter, or in a slot of its own when the
 * Interaction has no such parameter. A value that is known already stays.
 */
function applyDiscriminator(ctx: Context, parts: HttpPart[], d: Partial<Discriminator> | undefined, encoding: ReturnType<typeof bodyEncodingFor>) {
  if (!isCompleteDiscriminator(d)) return;
  const inJson = d.in === "body" && encoding === "json";
  // In a JSON body, a plain name is that of a top-level member.
  const place = inJson && !d.nameOrPath.startsWith("/") ? `/${pointerToken(d.nameOrPath)}` : d.nameOrPath;
  const same = (p: HttpPart) => (d.in === "header" ? p.name.toLowerCase() === place.toLowerCase() : (d.in === "body" ? (p.bodyPath ?? p.name) : p.name) === place);
  const part = parts.find((p) => p.location === d.in && same(p));
  if (part) {
    if (part.slot.value.kind === "missing") part.slot.value = { kind: "literal", value: d.value };
    return;
  }
  const whole = d.in === "body" && (encoding === "raw" || (inJson && parts.some((p) => p.location === "body" && (!p.bodyPath || p.bodyPath === "/"))));
  if (whole) {
    ctx.diagnostics.push({ code: "discriminator-not-applied", message: `The body is one value. Check that it holds ${d.nameOrPath} with the value ${JSON.stringify(d.value)}.`, target: d.nameOrPath });
    return;
  }
  const locator: LocatorStep[] = d.in !== "body" ? [{ in: d.in, name: place }] : [{ in: "body" }, inJson ? { decode: "json", pointer: place } : { decode: encoding, name: place }];
  const supplied = ctx.options.values?.[d.nameOrPath];
  const slot = pushSlot(ctx, d.nameOrPath, "parameter", locator, supplied !== undefined ? { kind: "supplied", value: supplied } : { kind: "literal", value: d.value }, { presence: "required" });
  parts.push({ slot, location: d.in, name: place, ...(d.in === "body" ? { bodyPath: place } : {}) });
}

function httpParts(
  ctx: Context,
  parameters: HttpParameter[],
  scheme: AuthScheme | undefined,
  bodyEncoding: "json" | "form" | "multipart" | "raw",
  /** Observation inputs handled elsewhere (GraphQL variables and arguments). */
  skip: Set<string> = new Set(),
): HttpPart[] {
  const byName = new Map(parameters.map((p) => [p.name, p]));
  const parts: HttpPart[] = [];
  const locatorFor = (location: string, name: string, bodyPath?: string): LocatorStep[] => {
    switch (location) {
      case "path":
      case "query":
      case "header":
      case "cookie":
        return [{ in: location, name }];
      default:
        if (bodyEncoding === "json") return [{ in: "body" }, { decode: "json", pointer: bodyPath && bodyPath !== "/" ? bodyPath : "" }];
        if (bodyEncoding === "form") return [{ in: "body" }, { decode: "form", name: bodyPath ?? name }];
        if (bodyEncoding === "multipart") return [{ in: "body" }, { decode: "multipart", name: bodyPath ?? name }];
        return [{ in: "body" }];
    }
  };
  for (const input of ctx.state?.request?.inputs ?? []) {
    const name = input.name ?? input.parameter ?? "";
    if (!input.location || !["path", "query", "header", "cookie", "body"].includes(input.location)) {
      ctx.diagnostics.push({ code: "unknown-parameter", message: `State input ${name} has no HTTP location.`, target: name });
      continue;
    }
    // An application can send one session value in two places, such as a bearer token that it also keeps in a cookie.
    // The scheme names one of them. The other is known by what it is made of.
    const session = isSessionInput(scheme, input.location, name) || /\$session\./.test(input.expression ?? "");
    const slot = pushSlot(ctx, name, "state", locatorFor(input.location, name, input.bodyPath), resolveValue(ctx, input, name), input, session);
    parts.push({ slot, location: input.location as HttpPart["location"], name, bodyPath: input.bodyPath });
  }
  const consumed = new Set<string>();
  // A location with an `x-` name is one this renderer does not know: the parameter is left out and reported once.
  const reported = new Set<string>();
  const unknownLocation = (parameter: HttpParameter): boolean => {
    if (["path", "query", "header", "cookie", "body"].includes(parameter.in)) return false;
    if (!reported.has(parameter.name)) ctx.diagnostics.push({ code: "unknown-location", message: `Parameter ${parameter.name} is sent in ${parameter.in}, which is not a location this renderer knows. It is left out of the request.`, target: parameter.name });
    reported.add(parameter.name);
    return true;
  };
  for (const input of ctx.observation?.inputs ?? []) {
    if (input.parameter && skip.has(input.parameter)) continue;
    const parameter = input.parameter ? byName.get(input.parameter) : undefined;
    const name = input.parameter ?? input.name ?? "";
    const location = parameter?.in ?? input.location;
    if (parameter && unknownLocation(parameter)) {
      consumed.add(parameter.name);
      continue;
    }
    if (!location || !["path", "query", "header", "cookie", "body"].includes(location)) {
      ctx.diagnostics.push({ code: "unknown-parameter", message: `Observation input ${name} matches no parameter and has no HTTP location.`, target: name });
      continue;
    }
    if (parameter) consumed.add(parameter.name);
    const bodyPath = input.bodyPath ?? parameter?.bodyPath;
    const meta = { ...parameter, ...(input.shapeRef ? { shapeRef: input.shapeRef } : {}), ...(input.shape ? { shape: input.shape } : {}), entityRef: input.entityRef ?? parameter?.entityRef };
    const value = resolveValue(ctx, input, name, 0, { ref: meta.shapeRef, entity: meta.entityRef });
    const slot = pushSlot(ctx, name, "observation", locatorFor(location, name, bodyPath), value, meta);
    parts.push({ slot, location: location as HttpPart["location"], name, bodyPath, repeatable: parameter?.repeatable });
  }
  for (const parameter of parameters) {
    if (consumed.has(parameter.name) || unknownLocation(parameter)) continue;
    const slot = pushSlot(ctx, parameter.name, "parameter", locatorFor(parameter.in, parameter.name, parameter.bodyPath), parameterValue(ctx, parameter), parameter);
    parts.push({ slot, location: parameter.in as HttpPart["location"], name: parameter.name, bodyPath: parameter.bodyPath, repeatable: parameter.repeatable });
  }
  return parts;
}

function bodyEncodingFor(contentType: string | undefined): "json" | "form" | "multipart" | "raw" {
  if (!contentType || /json/.test(contentType)) return "json";
  if (contentType.includes("application/x-www-form-urlencoded")) return "form";
  if (contentType.includes("multipart/form-data")) return "multipart";
  return "raw";
}

class RequestBuilder {
  path: string;
  /** [name, value, raw]: raw values (placeholders) are not percent-encoded. */
  query: Array<[string, string, boolean]> = [];
  headers = new Map<string, { name: string; value: string }>();
  cookies: string[] = [];
  constructor(path: string) {
    // A space or a character outside ASCII would break the request line. Dot segments and the names in braces stay.
    this.path = path.replace(/\{[^{}]*\}|[^\x21-\x7e]+/g, (m) => (m.startsWith("{") ? m : encodeURIComponent(m)));
  }
  header(name: string, value: string) {
    this.headers.set(name.toLowerCase(), { name, value });
  }
  apply(part: HttpPart, value: string) {
    const raw = part.slot.value.value === undefined;
    switch (part.location) {
      case "path":
        this.path = this.path.replaceAll(`{${part.name}}`, raw ? value : encodeURIComponent(value));
        break;
      case "query":
        this.query.push([part.name, value, raw]);
        break;
      case "header":
        this.header(part.name, value);
        break;
      case "cookie":
        // A semicolon would end the cookie.
        this.cookies.push(`${part.name}=${raw ? value : value.replaceAll(";", "%3B")}`);
        break;
    }
  }
  url(ctx: Context, baseUrl: string | undefined): string {
    if (!baseUrl) ctx.diagnostics.push({ code: "missing-base-url", message: "The Target Scope has no baseUrl.", target: ctx.interaction.id });
    const base = baseUrl ? baseUrl.replace(/[?#].*$/s, "").replace(/\/$/, "") : "${baseUrl}";
    const qs = this.query.map(([k, v, raw]) => `${encodeURIComponent(k)}=${raw ? v : encodeURIComponent(v)}`).join("&");
    return `${base}${this.path}${qs ? `${this.path.includes("?") ? "&" : "?"}${qs}` : ""}`;
  }
  finish(): Array<{ name: string; value: string }> {
    if (this.cookies.length) this.header("Cookie", this.cookies.join("; "));
    return [...this.headers.values()];
  }
}

function materializeHttp(ctx: Context, rep: RestRepresentation | DocumentRepresentation, scheme: AuthScheme | undefined, baseUrl: string | undefined): RequestTemplate["request"] {
  // A browser sends a form this way unless the form says otherwise.
  const contentType = rep.requestContentType ?? (ctx.interaction.protocol === "document" ? "application/x-www-form-urlencoded" : "application/json");
  const encoding = bodyEncodingFor(contentType);
  const parts = httpParts(ctx, rep.parameters ?? [], scheme, encoding);
  applyDiscriminator(ctx, parts, rep.discriminator, encoding);
  const b = new RequestBuilder(rep.path ?? "/");
  const body: Array<{ part: HttpPart; value: JsonValue | string }> = [];
  for (const part of parts) {
    const v = sentValue(ctx, part.slot);
    if (v === undefined) continue;
    const repeats = part.repeatable && Array.isArray(v) && (part.location === "query" || (part.location === "body" && (encoding === "form" || encoding === "multipart")));
    for (const value of repeats ? v : [v]) {
      if (part.location === "body") body.push({ part, value });
      else b.apply(part, text(value));
    }
  }
  let bodyOut: RequestTemplate["request"]["body"];
  if (body.length) {
    let bodyText: string;
    if (encoding === "json") {
      const whole = body.find(({ part }) => !part.bodyPath || part.bodyPath === "/");
      if (whole) bodyText = typeof whole.value === "string" && whole.part.slot.value.value === undefined ? whole.value : JSON.stringify(whole.value);
      else {
        const doc: Record<string, JsonValue> = {};
        body.forEach(({ part, value }) => setPointer(doc, part.bodyPath!, value));
        bodyText = JSON.stringify(doc);
      }
    } else if (encoding === "form") {
      bodyText = body
        .map(({ part, value }) => `${encodeURIComponent(part.bodyPath ?? part.name)}=${part.slot.value.value === undefined ? text(value) : encodeURIComponent(text(value))}`)
        .join("&");
    } else if (encoding === "multipart") {
      const boundary = "WASMSBoundary";
      bodyText =
        body.map(({ part, value }) => `--${boundary}\r\nContent-Disposition: form-data; name="${part.bodyPath ?? part.name}"\r\n\r\n${text(value)}`).join("\r\n") + `\r\n--${boundary}--\r\n`;
      b.header("Content-Type", `multipart/form-data; boundary=${boundary}`);
    } else {
      ctx.diagnostics.push({ code: "unsupported-content-type", message: `Body for ${contentType} is written as the first body value's text.`, target: contentType });
      bodyText = text(body[0]!.value);
    }
    if (!b.headers.has("content-type")) b.header("Content-Type", contentType);
    bodyOut = { contentType, text: bodyText };
  }
  return { method: rep.method, url: b.url(ctx, baseUrl), headers: b.finish(), ...(bodyOut ? { body: bodyOut } : {}) };
}

// ----- GraphQL -----

function materializeGraphql(ctx: Context, rep: GraphqlRepresentation, scheme: AuthScheme | undefined, baseUrl: string | undefined): RequestTemplate["request"] {
  const method = rep.method ?? "POST";
  const inputs = new Map((ctx.observation?.inputs ?? []).filter((i) => i.parameter).map((i) => [i.parameter!, i]));
  const b = new RequestBuilder(rep.path);
  const variables: Record<string, JsonValue> = {};

  // State inputs and HTTP headers of the operation.
  const handled = new Set([...(rep.variables ?? []).map((v) => v.name), ...(rep.arguments ?? []).map((a) => a.name)]);
  const headerParts = httpParts(ctx, rep.headers ?? [], scheme, "raw", handled);
  for (const part of headerParts) {
    const v = wireText(ctx, part.slot);
    if (v !== undefined && part.location !== "body") b.apply(part, v);
  }

  const inBody = method === "POST";
  const varLocator = (pointer: string): LocatorStep[] =>
    inBody ? [{ in: "body" }, { decode: "json", pointer: `/variables${pointer}` }] : [{ in: "query", name: "variables" }, { decode: "json", pointer }];
  for (const v of rep.variables ?? []) {
    const pointer = v.path ?? `/${pointerToken(v.name)}`;
    const input = inputs.get(v.name);
    const value = input ? resolveValue(ctx, input, v.name, 0, { ref: v.shapeRef, entity: v.entityRef }) : parameterValue(ctx, v);
    const slot = pushSlot(ctx, v.name, input ? "observation" : "parameter", varLocator(pointer), value, v);
    const w = sentValue(ctx, slot);
    if (w !== undefined) setPointer(variables, pointer, w as JsonValue);
  }
  const docLocator: LocatorStep[] = inBody ? [{ in: "body" }, { decode: "json", pointer: "/query" }] : [{ in: "query", name: "query" }];
  const written: SentArgument[] = [];
  for (const a of rep.arguments ?? []) {
    const input = inputs.get(a.name);
    const supplied = ctx.options.values?.[a.name];
    // Without an Observation, a default replaces the value written in the document.
    const byDefault = !input && supplied === undefined && !ctx.observation && a.default !== undefined;
    const value: SlotValue = byDefault ? parameterValue(ctx, a) : input || supplied !== undefined ? resolveValue(ctx, input ?? {}, a.name, 0, { ref: a.shapeRef, entity: a.entityRef }) : { kind: "in-document" };
    const slot = pushSlot(ctx, a.name, input ? "observation" : "parameter", [...docLocator, { decode: "graphql-argument", fieldPath: a.fieldPath, argument: a.argument, ...(a.valuePath ? { valuePath: a.valuePath } : {}) }], value, a);
    const w = value.kind === "in-document" ? undefined : sentValue(ctx, slot);
    if (w !== undefined) written.push({ fieldPath: a.fieldPath, argument: a.argument, ...(a.valuePath ? { valuePath: a.valuePath } : {}), value: w });
  }
  const { document, missing } = rep.document && written.length ? withGraphqlArguments(rep.document, rep.operationName, written) : { document: rep.document, missing: written };
  for (const m of missing) {
    const name = rep.arguments!.find((a) => a.fieldPath === m.fieldPath && a.argument === m.argument && (a.valuePath || "") === (m.valuePath || ""))!.name;
    ctx.diagnostics.push({ code: "graphql-argument-not-applied", message: `The document has no inline argument ${m.fieldPath}(${m.argument}${m.valuePath ?? ""}), so its value is recorded on the slot only.`, target: name });
  }

  const persisted = rep.persistedQuery && rep.documentHash ? { persistedQuery: { version: 1, sha256Hash: rep.documentHash.replace(/^sha256:/, "") } } : undefined;
  if (rep.persistedQuery && !rep.documentHash) ctx.diagnostics.push({ code: "persisted-query-without-hash", message: "persistedQuery is set but documentHash is missing.", target: ctx.interaction.id });
  const payload: Record<string, JsonValue> = {};
  if (document && !persisted) payload.query = document;
  if (rep.operationName) payload.operationName = rep.operationName;
  if (Object.keys(variables).length) payload.variables = variables;
  if (persisted) payload.extensions = persisted;

  if (inBody) {
    const contentType = rep.requestContentType ?? "application/json";
    if (!b.headers.has("content-type")) b.header("Content-Type", contentType);
    return { method, url: b.url(ctx, baseUrl), headers: b.finish(), body: { contentType, text: JSON.stringify(payload) } };
  }
  for (const [k, v] of Object.entries(payload)) b.query.push([k, typeof v === "string" ? v : JSON.stringify(v), false]);
  return { method, url: b.url(ctx, baseUrl), headers: b.finish() };
}

// ----- SOAP -----

function materializeSoap(ctx: Context, rep: SoapRepresentation, scheme: AuthScheme | undefined, baseUrl: string | undefined): RequestTemplate["request"] {
  const env = rep.soapVersion === "1.2" ? "soap12" : "soap";
  const header: XmlNode = { name: `${env}:Header`, children: [], attributes: [] };
  const op: XmlNode = { name: rep.operation, children: [], attributes: [] };
  const b = new RequestBuilder(rep.path);
  const byName = new Map((rep.parameters ?? []).map((p) => [p.name, p]));
  const consumed = new Set<string>();
  const bodyPath = (elementPath: string) => `/Envelope/Body/${rep.operation}/${elementPath}`;
  const locator = (where: string, path: string): LocatorStep[] =>
    where === "http-header" ? [{ in: "header", name: path }] : [{ in: "body" }, { decode: "xml", path: where === "soap-header" ? `/Envelope/Header/${path}` : bodyPath(path) }];
  const place = (where: string, path: string, slot: Slot, repeat = false) => {
    // An object or list is written as elements.
    const value = sentValue(ctx, slot);
    if (value === undefined) return;
    if (where === "http-header") b.header(path, text(value));
    else xmlInsert(where === "soap-header" ? header : op, path, value, repeat);
  };

  for (const input of ctx.state?.request?.inputs ?? []) {
    const name = input.name ?? input.parameter ?? "";
    const where = input.location === "header" ? "http-header" : (input.location ?? "");
    if (!["soap-header", "soap-body", "http-header"].includes(where)) continue;
    // WS-Security identifiers are named by element (location body); match the full path or its last element.
    const session =
      where === "http-header"
        ? isSessionInput(scheme, "header", name)
        : isSessionInput(scheme, "body", name) || isSessionInput(scheme, "body", name.split("/").pop()!);
    const slot = pushSlot(ctx, name, "state", locator(where, name), resolveValue(ctx, input, name), input, session);
    place(where, name, slot);
  }
  for (const input of ctx.observation?.inputs ?? []) {
    const p = input.parameter ? byName.get(input.parameter) : undefined;
    if (!p) {
      ctx.diagnostics.push({ code: "unknown-parameter", message: `Observation input ${input.parameter ?? input.name} matches no SOAP parameter.`, target: input.parameter ?? input.name });
      continue;
    }
    consumed.add(p.name);
    const path = p.elementPath ?? p.name;
    const slot = pushSlot(ctx, p.name, "observation", locator(p.in, path), resolveValue(ctx, input, p.name, 0, { ref: p.shapeRef, entity: p.entityRef }), p);
    place(p.in, path, slot, p.repeatable);
  }
  for (const p of rep.parameters ?? []) {
    if (consumed.has(p.name)) continue;
    const path = p.elementPath ?? p.name;
    const slot = pushSlot(ctx, p.name, "parameter", locator(p.in, path), parameterValue(ctx, p), p);
    place(p.in, path, slot, p.repeatable);
  }

  const prefixes = new Set([...prefixesIn(header), ...prefixesIn(op)]);
  prefixes.delete(env);
  const decls = [...prefixes]
    .sort()
    .map((prefix) => {
      const ns = { ...KNOWN_XML_PREFIXES, ...rep.namespaces }[prefix];
      if (!ns) ctx.diagnostics.push({ code: "unknown-xml-prefix", message: `XML prefix ${prefix} has no known namespace; declared as urn:wasms:prefix:${prefix}.`, target: prefix });
      return ` xmlns:${prefix}="${ns ?? `urn:wasms:prefix:${prefix}`}"`;
    })
    .join("");
  const envelope = [
    `<?xml version="1.0" encoding="utf-8"?>`,
    `<${env}:Envelope xmlns:${env}="${SOAP_NAMESPACES[rep.soapVersion]}"${decls}>`,
    ...(header.children.length ? [xmlWrite(header, "  ")] : []),
    `  <${env}:Body>`,
    // An unprefixed name is in the namespace that `xmlns` gives, so elements in none need a prefix on their parent instead.
    rep.elementForm === "unqualified" ? xmlWrite({ ...op, name: `op:${op.name}` }, "    ", ` xmlns:op="${escapeXml(rep.namespace)}"`) : xmlWrite(op, "    ", ` xmlns="${escapeXml(rep.namespace)}"`),
    `  </${env}:Body>`,
    `</${env}:Envelope>`,
  ].join("\n");
  let contentType: string;
  if (rep.soapVersion === "1.2") contentType = `application/soap+xml; charset=utf-8${rep.soapAction ? `; action="${rep.soapAction}"` : ""}`;
  else {
    contentType = "text/xml; charset=utf-8";
    if (!b.headers.has("soapaction")) b.header("SOAPAction", `"${rep.soapAction ?? ""}"`);
  }
  b.header("Content-Type", contentType);
  return { method: "POST", url: b.url(ctx, baseUrl), headers: b.finish(), body: { contentType, text: envelope } };
}

// ----- entry point -----

export function materialize(graph: Graph, options: MaterializeOptions): RequestTemplate {
  const interaction = graph.get(options.interactionId) as Interaction | undefined;
  if (!interaction || graph.typeOf(options.interactionId) !== "interaction") {
    throw new Error(`Interaction ${options.interactionId} is not in the graph`);
  }
  return materializeInteraction(graph, interaction, options);
}

/** As `materialize`, for an Interaction that need not be the one in the graph. */
export function materializeInteraction(graph: Graph, interaction: Interaction, options: Omit<MaterializeOptions, "interactionId">): RequestTemplate {
  const diagnostics: Diagnostic[] = [];
  const observation = options.observationId ? interaction.observations?.find((o) => o.id === options.observationId) : undefined;
  if (options.observationId && !observation) diagnostics.push({ code: "unknown-id", message: `Observation ${options.observationId} is not on ${interaction.id}.`, target: options.observationId });
  const stateId = options.stateId ?? observation?.stateRef;
  const state = stateId ? (graph.get(stateId) as State | undefined) : undefined;
  if (stateId && !state) diagnostics.push({ code: "unknown-id", message: `State ${stateId} is not in the graph.`, target: stateId });
  const scheme = state?.authSchemeRef ? (graph.get(state.authSchemeRef) as AuthScheme | undefined) : undefined;
  const iface = graph.interfaceOf(interaction);
  const targetScope = iface ? graph.targetScopeOf(iface) : undefined;

  const ctx: Context = { graph, options, interaction, observation, state, slots: [], diagnostics };
  let request: RequestTemplate["request"];
  const rep = interaction.representation;
  const transport = transportOf(interaction, iface);
  // A stand-in must never reach the Application, so it doesn't carry the Target Scope's address.
  const none = (): RequestTemplate["request"] => ({ method: "GET", url: NOT_MATERIALISED, headers: [] });
  // The Application sends an outbound request. No tool does, so there is nothing to build.
  if (isOutbound(interaction)) {
    diagnostics.push({ code: "outbound", message: `${interaction.name} is a request that the Application sends (direction: outbound). It is not materialised.`, target: interaction.id });
    request = none();
  } else if (protocolInfo(interaction.protocol) && transport !== "http" && interaction.protocol !== "websocket") {
    diagnostics.push({ code: "unsupported-transport", message: `${interaction.protocol} over ${transport} is not materialised.`, target: interaction.id });
    request = none();
  } else {
    switch (interaction.protocol) {
      case "rest":
      case "document":
        request = materializeHttp(ctx, rep as RestRepresentation, scheme, targetScope?.baseUrl);
        break;
      case "graphql":
        request = materializeGraphql(ctx, rep as GraphqlRepresentation, scheme, targetScope?.baseUrl);
        break;
      case "soap":
        request = materializeSoap(ctx, rep as SoapRepresentation, scheme, targetScope?.baseUrl);
        break;
      default:
        diagnostics.push({ code: "unsupported-protocol", message: `Protocol ${interaction.protocol} is not materialised.`, target: interaction.id });
        request = none();
    }
  }

  // Without an Observation the values are the defaults, and a required parameter without one leaves a gap.
  if (!observation && !isOutbound(interaction)) {
    for (const slot of ctx.slots) {
      const first = slot.locator[0];
      const required = slot.presence === "required" || (!!first && "in" in first && first.in === "path");
      if (slot.origin === "parameter" && required && slot.value.kind === "missing") {
        diagnostics.push({ code: "no-default", message: `Parameter ${slot.parameter} is required and has no default, and no Observation was given.`, target: slot.parameter });
      }
    }
  }

  const session: SessionPlan | undefined = state
    ? {
        stateRef: state.id,
        ...(state.principalRef ? { principalRef: state.principalRef } : {}),
        ...(scheme ? { authSchemeRef: scheme.id, authSchemeType: scheme.type } : {}),
        ...(state.establishedBy ? { establishedBy: state.establishedBy } : {}),
        ...(state.session?.refreshWorkflowRef ? { refreshWorkflowRef: state.session.refreshWorkflowRef } : {}),
        ...(state.session?.expiresAfterSeconds !== undefined ? { expiresAfterSeconds: state.session.expiresAfterSeconds } : {}),
        identifiers: scheme?.sessionIdentifiers ?? [],
        companionTokens: scheme?.companionTokens ?? [],
        ...(scheme?.csrf ? { csrf: scheme.csrf } : {}),
        ...(scheme?.sessionCheck ? { sessionCheck: scheme.sessionCheck } : {}),
        ...(scheme?.unauthenticatedSignature ? { unauthenticatedSignature: scheme.unauthenticatedSignature } : {}),
        ...(state.session?.loggedOutSignature ? { loggedOutSignature: state.session.loggedOutSignature } : {}),
      }
    : undefined;

  return {
    format: TEMPLATE_FORMAT,
    source: {
      interactionRef: interaction.id,
      basis: observation ? "observation" : "defaults",
      ...(observation ? { observationRef: observation.id } : {}),
      ...(state ? { stateRef: state.id } : {}),
      ...(targetScope ? { targetScopeRef: targetScope.id } : {}),
      protocol: interaction.protocol,
      ...(interaction.safety ? { safety: interaction.safety } : {}),
    },
    sendable: request.url !== NOT_MATERIALISED,
    request,
    slots: ctx.slots,
    ...(session ? { session } : {}),
    diagnostics,
  };
}
