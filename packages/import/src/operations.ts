// GraphQL and SOAP requests as Interactions (docs/protocols.md). Every operation of such an API is sent to one address,
// so the operation tells Interactions apart, not the path.
import {
  graphqlDocumentHash,
  graphqlError,
  inferShape,
  interactionSignature,
  isSoapFault,
  normalizeGraphqlDocument,
  readGraphql,
  readSoap,
  requestParameters,
  soapFaultCode,
  type CapturedRequest,
  type Criterion,
  type Graph,
  type GraphqlArgument,
  type GraphqlCall,
  type GraphqlRepresentation,
  type HarEntry,
  type Interaction,
  type Interface,
  type JsonValue,
  type Safety,
  type Shape,
  type SoapParameter,
  type SoapRepresentation,
} from "@wasms/core";
import { mergeShapes, shapeOfValue } from "./shapes.js";

export interface Operation {
  protocol: "graphql" | "soap";
  representation: GraphqlRepresentation | SoapRepresentation;
  name: string;
  safety: Safety;
}

/** What is known of the operations that clients send by hash only, from requests that also hold the document. */
export type PersistedOperations = Map<string, GraphqlCall>;

export function persistedOperations(requests: CapturedRequest[]): PersistedOperations {
  const known: PersistedOperations = new Map();
  for (const r of requests) {
    const call = readGraphql(r);
    if (call?.persistedHash && call.document && !known.has(call.persistedHash)) known.set(call.persistedHash, call);
  }
  return known;
}

/** The operation a request calls, as the Interaction to create for it; undefined for any other request. `path` is relative to the Target Scope, and `namespaces` are the SOAP prefixes to use. */
export async function operationOf(request: CapturedRequest, path: string, options: { ignoreHeaders: Iterable<string>; persisted: PersistedOperations; namespaces?: Record<string, string> }): Promise<Operation | undefined> {
  const headers = () => requestParameters({ ...request, body: undefined }, "/", { ignoreHeaders: options.ignoreHeaders }).parameters.filter((p) => p.in === "header");
  const sent = readGraphql(request);
  if (sent) {
    const call: GraphqlCall = sent.document || !sent.persistedHash ? sent : { ...(options.persisted.get(sent.persistedHash) ?? sent), persistedHash: sent.persistedHash };
    const documentHash = call.persistedHash ?? (call.operationName ? undefined : await graphqlDocumentHash(call.document!));
    const taken = new Set<string>();
    const variables = (sent.document ? call : { ...call, variables: call.variables.map((v) => sent.variables.find((x) => x.name === v.name) ?? v) }).variables.map((v) => {
      taken.add(v.name);
      const shape = v.value === undefined || v.value === null ? (v.shape ?? ({ kind: "opaque" } as Shape)) : typed(shapeOfValue(v.value), v.shape);
      return { name: v.name, presence: v.required ? ("required" as const) : ("optional" as const), shape };
    });
    const args: GraphqlArgument[] = call.arguments.map(({ value, ...at }) => ({ name: argumentName(at, taken), ...at, shape: value === null ? { kind: "opaque" } : shapeOfValue(value) }) as GraphqlArgument);
    const own = headers();
    return {
      protocol: "graphql",
      representation: {
        path,
        ...(request.method.toUpperCase() === "GET" ? { method: "GET" } : { method: "POST" }),
        ...(call.operationType === "subscription" ? { transport: "http" as const } : {}),
        operationType: call.operationType,
        ...(call.operationName ? { operationName: call.operationName } : {}),
        ...(call.document ? { document: call.document } : {}),
        ...(documentHash ? { documentHash } : {}),
        ...(sent.document ? {} : { persistedQuery: true }),
        ...(variables.length ? { variables } : {}),
        ...(args.length ? { arguments: args } : {}),
        ...(own.length ? { headers: own } : {}),
      } as GraphqlRepresentation,
      name: `${call.operationType} ${call.operationName ?? (call.fields.length ? `{ ${call.fields.slice(0, 3).join(", ")}${call.fields.length > 3 ? ", …" : ""} }` : (documentHash ?? "").slice(7, 15))}`,
      safety: call.operationType === "query" ? "safe" : "state-changing",
    };
  }
  const call = readSoap(request, options.namespaces);
  if (!call) return undefined;
  const taken = new Set<string>();
  const parameters = [
    ...headers()
      .filter((h) => h.name.toLowerCase() !== "soapaction")
      .map((h): SoapParameter => (taken.add(h.name), { name: h.name, in: "http-header", shape: h.shape! })),
    ...call.parts.map((p): SoapParameter => ({ name: elementParameter(p.elementPath, taken, call.operation), in: p.in, elementPath: p.elementPath, ...(p.repeatable ? { repeatable: true } : {}), shape: xmlShape(p.elementPath, p.repeatable ? (p.value as JsonValue[]) : [p.value]) })),
  ];
  return {
    protocol: "soap",
    representation: {
      path,
      soapVersion: call.soapVersion,
      ...(call.soapAction !== undefined ? { soapAction: call.soapAction } : {}),
      operation: call.operation,
      namespace: call.namespace,
      ...(call.elementForm ? { elementForm: call.elementForm } : {}),
      ...(Object.keys(call.namespaces).length ? { namespaces: call.namespaces } : {}),
      ...(parameters.length ? { parameters } : {}),
    },
    name: call.operation,
    // The name may say that it only reads, but nothing in the request does.
    safety: "state-changing",
  };
}

/** The declared type wins where the sample is only one of its forms, such as an ID that looks like a number. */
const typed = (seen: Shape, declared: Shape | undefined): Shape => (declared && declared.kind !== seen.kind && ["string", "number"].includes(declared.kind) && ["integer", "uuid", "datetime"].includes(seen.kind) ? declared : seen);

function free(names: string[], taken: Set<string>): string {
  let name = names.find((n) => !taken.has(n));
  for (let n = 2; !name; n++) if (!taken.has(`${names.at(-1)}_${n}`)) name = `${names.at(-1)}_${n}`;
  taken.add(name);
  return name;
}

function argumentName(at: { fieldPath: string; argument: string; valuePath?: string }, taken: Set<string>): string {
  const fields = at.fieldPath.split(".");
  const inner = (at.valuePath ?? "").split("/").filter(Boolean);
  const short = inner.at(-1) ?? at.argument;
  return free([short, `${fields.at(-1)}_${short}`, [...fields, at.argument, ...inner].join("_")], taken);
}

const localName = (step: string) => step.replace(/^@/, "").replace(/^.*:/, "");

function elementParameter(elementPath: string, taken: Set<string>, operation: string): string {
  const steps = elementPath.split("/").filter(Boolean).map(localName);
  return free(steps.length ? [steps.at(-1)!, steps.slice(-2).join("_"), steps.join("_")] : [operation], taken);
}

/** The Shape of what an element holds, from the values seen. */
function xmlShape(elementPath: string, values: JsonValue[]): Shape {
  return values.map((v) => xmlValueShape(localName(elementPath.split("/").at(-1) ?? ""), v)).reduce(mergeShapes);
}

function xmlValueShape(elementName: string, value: JsonValue): Shape {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value === "" ? { kind: "string" } : inferShape(value);
  const entries = Object.entries(value);
  const entry = (key: string, v: JsonValue) => ({ key, ...(Array.isArray(v) ? { repeatable: true } : {}), shape: xmlShape(key, Array.isArray(v) ? v : [v]) });
  const attributes = entries.filter(([k]) => k.startsWith("@")).map(([k, v]) => entry(k.slice(1), v));
  const children = entries.filter(([k]) => !k.startsWith("@") && k !== "#text").map(([k, v]) => entry(k, v));
  return {
    kind: "xml-element",
    elementName,
    ...(attributes.length ? { attributes } : {}),
    ...(children.length ? { children } : {}),
    ...("#text" in value ? { textContent: { shape: inferShape(value["#text"]) } } : {}),
  } as Shape;
}

/** The Interaction on an Interface that calls the same operation. */
export function findOperation(graph: Graph, iface: Interface, operation: Operation): Interaction | undefined {
  const all = graph.interactionsOf(iface.id).filter((i) => i.protocol === operation.protocol);
  if (operation.protocol === "graphql") {
    // Without its document, the hash says more about an operation than its name and a guessed type.
    const { document, documentHash, operationName, path } = operation.representation as GraphqlRepresentation;
    const at = all.map((i) => [i, i.representation as GraphqlRepresentation] as const).filter(([, rep]) => rep.path === path);
    const same = document || !documentHash ? undefined : at.find(([, rep]) => rep.documentHash === documentHash);
    if (same) return same[0];
    // The model can have another hash for an operation without a name, such as the client's own. Its document tells.
    if (document && !operationName) {
      const normal = normalizeGraphqlDocument(document);
      const equal = at.find(([, rep]) => !rep.operationName && rep.document && normalizeGraphqlDocument(rep.document) === normal);
      if (equal) return equal[0];
    }
  }
  const signature = interactionSignature(operation);
  return all.find((i) => interactionSignature(i) === signature);
}

interface Parameter {
  name: string;
  presence?: string;
  shape?: Shape;
  repeatable?: boolean;
}

/**
 * Adds what another request of the same operation shows. `own` says that the Interaction is as an import made it, so that
 * its Shapes and presence may still change; `fresh` that this import made it, so that no Observation names its parameters
 * yet; `accepted` that the server accepted the request, so that its values say something.
 */
export function mergeOperation(interaction: Interaction, operation: Operation, options: { own: boolean; fresh: boolean; accepted: boolean; replace: boolean }): void {
  const merge = <T extends Parameter>(have: T[] | undefined, seen: T[] | undefined, key: (p: T) => string, others: () => Parameter[], rename: (p: T, name: string) => T): T[] | undefined => {
    const list = have ?? [];
    for (const p of seen ?? []) {
      const same = list.find((q) => key(q) === key(p));
      if (same) {
        if (options.own && options.accepted && same.shape && p.shape) same.shape = options.replace ? p.shape : mergeShapes(same.shape, p.shape);
        if (p.repeatable) same.repeatable ??= true;
        continue;
      }
      const name = free([p.name], new Set(others().map((q) => q.name)));
      list.push({ ...(name === p.name ? p : rename(p, name)), ...(options.own || p.presence !== "required" ? { presence: "optional" } : {}) });
    }
    // A parameter that this request lacks is optional.
    if (options.own) for (const q of list) if (!(seen ?? []).some((p) => key(p) === key(q))) q.presence ??= "optional";
    return list.length ? list : undefined;
  };
  const assign = <T extends object, K extends keyof T>(target: T, key: K, value: T[K] | undefined) => void (value === undefined ? delete target[key] : (target[key] = value));

  if (operation.protocol === "graphql") {
    const rep = interaction.representation as GraphqlRepresentation;
    const seen = operation.representation as GraphqlRepresentation;
    const all = () => [...(rep.variables ?? []), ...(rep.arguments ?? []), ...(rep.headers ?? [])] as Parameter[];
    if (options.own) {
      if (!rep.document && seen.document) rep.document = seen.document;
      if (!rep.documentHash && seen.documentHash) rep.documentHash = seen.documentHash;
    }
    assign(rep, "variables", merge(rep.variables, seen.variables, (v) => v.path ?? `/${v.name}`, all, (v, name) => ({ ...v, name, path: v.path ?? `/${v.name}` })));
    assign(rep, "arguments", merge(rep.arguments, seen.arguments, (a) => JSON.stringify([a.fieldPath, a.argument, a.valuePath || ""]), all, (a, name) => ({ ...a, name })));
    assign(rep, "headers", merge(rep.headers, seen.headers, (h) => h.name.toLowerCase(), all, (h) => h)); // a header has only the name that is sent
    return;
  }
  const rep = interaction.representation as SoapRepresentation;
  let seen = (operation.representation as SoapRepresentation).parameters ?? [];
  const under = (p: SoapParameter, q: SoapParameter) => p.in === q.in && (p.elementPath ?? p.name).startsWith(`${q.elementPath ?? q.name}/`);
  // An element sent once in one request and several times in another is one repeated parameter, with its parts inside.
  const list = (rep.parameters ?? []).filter((p) => !options.fresh || !seen.some((q) => q.repeatable && under(p, q)));
  // In an earlier model the parts stay, because its Observations name them, and the mapping checks report the element.
  seen = seen.filter((p) => !list.some((q) => ((q.repeatable || q.shape?.kind === "xml-element") && under(p, q)) || (p.repeatable && under(q, p))));
  const namespaces = (operation.representation as SoapRepresentation).namespaces;
  if (namespaces) rep.namespaces = { ...namespaces, ...rep.namespaces };
  const key = (p: SoapParameter) => (p.in === "http-header" ? `h ${(p.elementPath ?? p.name).toLowerCase()}` : `${p.in} ${p.elementPath ?? p.name}`);
  assign(rep, "parameters", merge(list, seen, key, () => list, (p, name) => ({ ...p, name, elementPath: p.elementPath ?? p.name })));
}

/**
 * Criteria that tell results apart which come with the same status, for all the exchanges of one Observation.
 * `partial` are exchanges of the same operation in which fields were withheld.
 */
export function resultCriteria(protocol: string, entries: HarEntry[], field: string | undefined, partial: HarEntry[] = []): Criterion[] {
  const context = "$response.body";
  if (protocol === "graphql") {
    const errors = entries.map(graphqlError);
    if (errors.every(Boolean) && new Set(errors.map((e) => e!.data)).size === 1) {
      const [code] = new Set(errors.map((e) => e!.code));
      return [{ context, type: "jsonpath", condition: code && errors.every((e) => e!.code === code) ? `$.errors[0].extensions.code == ${JSON.stringify(code)}` : "$.errors[0]" }];
    }
    const there = (path: string) => entries.every((e) => (dataField(e, path) ?? null) !== null);
    const notNull = (path: string): Criterion => ({ context, type: "jsonpath", condition: `$.data.${path} != null` });
    const withheld = errors.some(Boolean) ? [] : [...new Set(partial.flatMap(withheldFields))].filter((path) => path !== field && there(path));
    return [...(field && there(field) ? [{ context, type: "jsonpath" as const, condition: `$.data.${field}` }, notNull(field)] : []), ...withheld.map(notNull)];
  }
  if (protocol === "soap") {
    const faults = entries.map(isSoapFault);
    if (faults.every(Boolean)) {
      const codes = [...new Set(entries.map(soapFaultCode))].sort();
      const code = (c: string) => c.replace(/\./g, "\\.");
      return [
        { context, type: "xpath", condition: "//*[local-name()='Fault']" },
        ...(codes.every((c) => c !== undefined) ? [{ context, type: "regex" as const, condition: `<([\\w.-]+:)?(faultcode|Value)\\b[^>]*>\\s*([\\w.-]+:)?(${codes.map(code).join("|")})\\s*<` }] : []),
      ];
    }
    if (!faults.some(Boolean)) return [{ context, type: "xpath", condition: "not(//*[local-name()='Fault'])" }];
  }
  return [];
}

function graphqlAnswer(entry: HarEntry): { data?: unknown; errors?: Array<{ path?: unknown }> } | undefined {
  const { text = "", encoding } = entry.response?.content ?? {};
  try {
    return (JSON.parse(encoding === "base64" ? Buffer.from(text, "base64").toString("utf8") : text) as object | null) ?? undefined;
  } catch {
    return undefined;
  }
}

/** The value at a path such as `book.notes` in the data of a GraphQL answer. */
const dataField = (entry: HarEntry, path: string): unknown =>
  path.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), graphqlAnswer(entry)?.data);

/** The fields that a GraphQL answer says it withheld, apart from those in lists. */
const withheldFields = (entry: HarEntry): string[] =>
  (graphqlAnswer(entry)?.errors ?? []).flatMap(({ path }) => (Array.isArray(path) && path.length && path.every((p) => typeof p === "string") ? [path.join(".")] : []));

/** A value without the members that sound like a secret, which stay out of the model. */
export function withoutSecrets(value: JsonValue, secret: RegExp): JsonValue {
  if (Array.isArray(value)) return value.map((v) => withoutSecrets(v, secret));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).flatMap(([k, v]) => (secret.test(k) && typeof v !== "object" ? [] : [[k, withoutSecrets(v, secret)]])));
}

/** Names and values that a request sends, wherever its protocol puts them, for finding a user name and a password. */
export function sentFields(request: CapturedRequest, body: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const add = (from: unknown, depth: number) => {
    if (!from || typeof from !== "object" || Array.isArray(from)) return;
    for (const [k, v] of Object.entries(from)) {
      if (v && typeof v === "object") {
        if (depth < 3) add(v, depth + 1);
      } else out[k] ??= v;
    }
  };
  const call = readGraphql(request);
  if (call) {
    add(Object.fromEntries(call.variables.map((v) => [v.name, v.value])), 0);
    for (const a of call.arguments) add({ [(a.valuePath ?? "").split("/").at(-1) || a.argument]: a.value }, 0);
    return out;
  }
  if (body?.jsonrpc === "2.0") add(body.params, 0);
  return { ...out, ...body };
}
