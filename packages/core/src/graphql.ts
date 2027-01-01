// Reads GraphQL operations from captured HTTP requests (docs/protocols.md, "GraphQL"): what the operation is,
// the variables sent with it and the values written into its document.
import { Kind, parse, print, visit, type ConstValueNode, type DocumentNode, type FragmentDefinitionNode, type OperationDefinitionNode, type SelectionSetNode, type TypeNode, type ValueNode } from "graphql";
import { capturedRequest, headerValue, responseText, type CapturedRequest } from "./capture.js";
import { hashText } from "./evidence.js";
import type { GraphqlRepresentation, HarEntry, Interaction, JsonValue, Shape } from "./types.js";

export interface SentVariable {
  name: string;
  /** Absent when the request leaves the variable out. */
  value?: JsonValue;
  /** The operation cannot run without it: its type is not null and it has no default. */
  required: boolean;
  /** From the declared type, for when the value says nothing. Absent when the operation does not declare the variable. */
  shape?: Shape;
}

export interface SentArgument {
  fieldPath: string;
  argument: string;
  valuePath?: string;
  value: JsonValue;
}

export interface GraphqlCall {
  operationType: "query" | "mutation" | "subscription";
  operationName?: string;
  document?: string;
  /** The hash that the client sends beside or in place of the document. */
  persistedHash?: string;
  variables: SentVariable[];
  arguments: SentArgument[];
  /** Fields that the operation asks for at the top, by response name. */
  fields: string[];
  /** Members of the request that are no part of GraphQL over HTTP as WASMS models it. */
  unknown: string[];
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function parsed(document: string): DocumentNode | undefined {
  try {
    const doc = parse(document, { noLocation: false, maxTokens: 20_000 });
    return doc.definitions.some((d) => d.kind === Kind.OPERATION_DEFINITION) ? doc : undefined;
  } catch {
    return undefined;
  }
}

const operationOf = (doc: DocumentNode, name: string | undefined): OperationDefinitionNode | undefined => {
  const operations = doc.definitions.filter((d) => d.kind === Kind.OPERATION_DEFINITION);
  return name ? operations.find((o) => o.name?.value === name) : operations.length === 1 ? operations[0] : undefined;
};

const fragmentsOf = (doc: DocumentNode) => new Map(doc.definitions.filter((d): d is FragmentDefinitionNode => d.kind === Kind.FRAGMENT_DEFINITION).map((f) => [f.name.value, f]));

const hasVariable = (v: ValueNode): boolean =>
  v.kind === Kind.VARIABLE || (v.kind === Kind.LIST && v.values.some(hasVariable)) || (v.kind === Kind.OBJECT && v.fields.some((f) => hasVariable(f.value)));

function literal(v: ConstValueNode): JsonValue {
  switch (v.kind) {
    case Kind.INT:
    case Kind.FLOAT:
      return Number(v.value);
    case Kind.NULL:
      return null;
    case Kind.LIST:
      return v.values.map(literal);
    case Kind.OBJECT:
      return Object.fromEntries(v.fields.map((f) => [f.name.value, literal(f.value)]));
    default:
      return v.value;
  }
}

interface FoundArgument extends Omit<SentArgument, "value"> {
  node: ConstValueNode;
}

/** The values written into an operation, in document order. An object is read member by member, a list as one value. */
function inlineArguments(doc: DocumentNode, operation: OperationDefinitionNode): FoundArgument[] {
  const fragments = fragmentsOf(doc);
  const found: FoundArgument[] = [];
  const value = (v: ValueNode, at: Omit<FoundArgument, "node" | "valuePath">, pointer: string) => {
    if (v.kind === Kind.OBJECT && v.fields.length) for (const f of v.fields) value(f.value, at, `${pointer}/${f.name.value}`);
    else if (v.kind === Kind.LIST && hasVariable(v)) v.values.forEach((x, i) => value(x, at, `${pointer}/${i}`));
    else if (v.kind !== Kind.VARIABLE) found.push({ ...at, ...(pointer ? { valuePath: pointer } : {}), node: v as ConstValueNode });
  };
  const walk = (set: SelectionSetNode | undefined, path: string[], open: Set<string>) => {
    for (const s of set?.selections ?? []) {
      if (s.kind === Kind.FIELD) {
        const at = [...path, s.alias?.value ?? s.name.value];
        for (const a of s.arguments ?? []) value(a.value, { fieldPath: at.join("."), argument: a.name.value }, "");
        walk(s.selectionSet, at, open);
      } else if (s.kind === Kind.INLINE_FRAGMENT) walk(s.selectionSet, path, open);
      else {
        const name = s.name.value;
        // A fragment that contains itself is invalid, and would have no end.
        if (!open.has(name)) walk(fragments.get(name)?.selectionSet, path, new Set([...open, name]));
      }
    }
  };
  walk(operation.selectionSet, [], new Set());
  return found;
}

const argumentKey = (a: Omit<SentArgument, "value">) => JSON.stringify([a.fieldPath, a.argument, a.valuePath || ""]);

function typeShape(type: TypeNode): Shape {
  if (type.kind === Kind.NON_NULL_TYPE) return typeShape(type.type);
  if (type.kind === Kind.LIST_TYPE) return { kind: "json-array", items: { shape: typeShape(type.type) } };
  const kinds: Record<string, Shape["kind"]> = { Int: "integer", Float: "number", Boolean: "boolean", String: "string", ID: "string" };
  return { kind: kinds[type.name.value] ?? "opaque" } as Shape;
}

function json(text: string | null | undefined): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The payload of a GraphQL request: the JSON body of a POST, or the query string of a GET. */
function payloadOf(request: CapturedRequest): unknown {
  const method = request.method.toUpperCase();
  if (method === "POST") return /json/i.test(headerValue(request.headers, "content-type") ?? "") ? json(request.body) : undefined;
  if (method !== "GET" || !URL.canParse(request.url)) return undefined;
  const params = new URL(request.url).searchParams;
  if (!params.has("query") && !params.has("extensions")) return undefined;
  return Object.fromEntries([...params].map(([k, v]) => [k, k === "variables" || k === "extensions" ? (json(v) ?? v) : v]));
}

const persistedHashOf = (payload: Record<string, unknown>): string | undefined => {
  const persisted = isObject(payload.extensions) ? payload.extensions.persistedQuery : undefined;
  const hash = isObject(persisted) ? persisted.sha256Hash : undefined;
  return typeof hash === "string" && /^[0-9a-f]{64}$/i.test(hash) ? hash.toLowerCase() : undefined;
};

function callOf(payload: unknown): GraphqlCall | undefined {
  if (!isObject(payload)) return undefined;
  const persistedHash = persistedHashOf(payload);
  const document = typeof payload.query === "string" && payload.query ? payload.query : undefined;
  if (!document && !persistedHash) return undefined;
  const doc = document ? parsed(document) : undefined;
  if (document && !doc) return undefined;
  const name = typeof payload.operationName === "string" && payload.operationName ? payload.operationName : undefined;
  const operation = doc && operationOf(doc, name);
  if (doc && !operation) return undefined;
  const sent = isObject(payload.variables) ? (payload.variables as Record<string, JsonValue>) : {};
  const variables: SentVariable[] = (operation?.variableDefinitions ?? []).map((v) => ({
    name: v.variable.name.value,
    ...(Object.hasOwn(sent, v.variable.name.value) ? { value: sent[v.variable.name.value]! } : {}),
    required: v.type.kind === Kind.NON_NULL_TYPE && !v.defaultValue,
    shape: typeShape(v.type),
  }));
  for (const [key, value] of Object.entries(sent)) if (!variables.some((v) => v.name === key)) variables.push({ name: key, value, required: false });
  const args = new Map<string, SentArgument>();
  for (const { node, ...at } of doc && operation ? inlineArguments(doc, operation) : []) if (!args.has(argumentKey(at))) args.set(argumentKey(at), { ...at, value: literal(node) });
  const operationName = operation?.name?.value ?? name;
  // Clients name themselves here; it says nothing about the operation.
  const extensions = isObject(payload.extensions) ? Object.keys(payload.extensions).filter((k) => k !== "persistedQuery" && k !== "clientLibrary") : [];
  return {
    operationType: operation?.operation ?? "query",
    ...(operationName ? { operationName } : {}),
    ...(document ? { document } : {}),
    ...(persistedHash ? { persistedHash: `sha256:${persistedHash}` } : {}),
    variables,
    arguments: [...args.values()],
    fields: (operation?.selectionSet.selections ?? []).flatMap((s) => (s.kind === Kind.FIELD ? [s.alias?.value ?? s.name.value] : [])),
    unknown: [...Object.keys(payload).filter((k) => !["query", "variables", "operationName", "extensions"].includes(k)), ...extensions.map((k) => `extensions.${k}`)],
  };
}

/** The GraphQL operation a request sends; undefined when it sends none, or several at once. */
export const readGraphql = (request: CapturedRequest): GraphqlCall | undefined => callOf(payloadOf(request));

const looksLikeCall = (payload: unknown) => isObject(payload) && ((typeof payload.query === "string" && !!payload.query) || !!persistedHashOf(payload));

/**
 * The operations that a request sends as one GraphQL batch, each as if it was sent alone: with its member of the request,
 * and its member of the answer. Undefined when the request is not a batch. A server that refuses the batch answers once,
 * and that is the answer to every operation.
 */
export function graphqlBatch(entry: HarEntry): HarEntry[] | undefined {
  if (!/^\s*\[/.test(entry.request.postData?.text ?? "")) return undefined;
  const sent = payloadOf(capturedRequest(entry));
  if (!Array.isArray(sent) || !sent.length || !sent.every(looksLikeCall) || !sent.some(callOf)) return undefined;
  const answers = json(responseText(entry));
  const own = Array.isArray(answers) && answers.length === sent.length ? answers : undefined;
  return sent.map((payload, n): HarEntry => {
    const { encoding: _, size: __, ...content } = entry.response?.content ?? {};
    return {
      ...entry,
      request: { ...entry.request, postData: { ...entry.request.postData, text: JSON.stringify(payload) } },
      ...(entry.response && own ? { response: { ...entry.response, content: { ...content, text: JSON.stringify(own[n]) } } } : {}),
    };
  });
}

/** What an exchange says about one Interaction: all of it, or of a GraphQL batch the operations that the Interaction describes. */
export function entriesOf(interaction: Pick<Interaction, "protocol" | "representation">, entry: HarEntry): HarEntry[] {
  const batch = interaction.protocol === "graphql" ? graphqlBatch(entry) : undefined;
  if (!batch) return [entry];
  const rep = interaction.representation as GraphqlRepresentation;
  const document = rep.document && !rep.operationName ? normalizeGraphqlDocument(rep.document) : undefined;
  return batch.filter((part) => {
    const call = readGraphql(capturedRequest(part));
    if (!call) return false;
    if (call.persistedHash && call.persistedHash === rep.documentHash) return true;
    if (call.operationName) return call.operationName === rep.operationName && (!call.document || call.operationType === rep.operationType);
    return !!document && !!call.document && normalizeGraphqlDocument(call.document) === document;
  });
}

/**
 * The document in a form that is the same for every request of one operation: printed without comments, with one layout,
 * and with the values written into it blanked (numbers 0, text "", lists [], objects {}).
 */
export function normalizeGraphqlDocument(document: string): string {
  const doc = parsed(document);
  if (!doc) return document;
  const blank = (v: ValueNode): ValueNode => {
    if (v.kind === Kind.INT || v.kind === Kind.FLOAT) return { kind: Kind.INT, value: "0" };
    if (v.kind === Kind.STRING) return { kind: Kind.STRING, value: "" };
    if (v.kind === Kind.OBJECT) return { ...v, fields: v.fields.map((f) => ({ ...f, value: blank(f.value) })) };
    if (v.kind === Kind.LIST) return hasVariable(v) ? { ...v, values: v.values.map(blank) } : { kind: Kind.LIST, values: [] };
    // An enum, a boolean and null can take the place of one another and of nothing else that tells operations apart.
    return v.kind === Kind.VARIABLE ? v : { kind: Kind.NULL };
  };
  return print(visit(doc, { Argument: (node) => ({ ...node, value: blank(node.value) }) }));
}

/** Identifies an operation without a name (`documentHash`): the sha256 of its normalised document. */
export const graphqlDocumentHash = (document: string): Promise<string> => hashText(normalizeGraphqlDocument(document));

function graphqlLiteral(value: JsonValue, like: ValueNode | undefined): string {
  if (typeof value === "string") return like?.kind === Kind.ENUM && /^[_A-Za-z][_0-9A-Za-z]*$/.test(value) ? value : JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v, i) => graphqlLiteral(v, like?.kind === Kind.LIST ? (like.values[i] ?? like.values[0]) : undefined)).join(", ")}]`;
  if (value && typeof value === "object") {
    const fields = like?.kind === Kind.OBJECT ? like.fields : [];
    return `{${Object.entries(value).map(([k, v]) => `${k}: ${graphqlLiteral(v, fields.find((f) => f.name.value === k)?.value)}`).join(", ")}}`;
  }
  return String(value);
}

/** Writes values into a document in place of those of its inline arguments. `missing` are those the document has no place for. */
export function withGraphqlArguments(document: string, operationName: string | undefined, values: SentArgument[]): { document: string; missing: SentArgument[] } {
  const doc = parsed(document);
  const operation = doc && (operationOf(doc, operationName) ?? operationOf(doc, undefined));
  if (!doc || !operation) return { document, missing: values };
  const found = inlineArguments(doc, operation);
  const edits = new Map<number, { end: number; text: string }>();
  const missing: SentArgument[] = [];
  for (const v of values) {
    const places = found.filter((f) => argumentKey(f) === argumentKey(v));
    if (!places.length) missing.push(v);
    for (const { node } of places) edits.set(node.loc!.start, { end: node.loc!.end, text: graphqlLiteral(v.value, node) });
  }
  let out = document;
  for (const [start, { end, text }] of [...edits].sort(([a], [b]) => b - a)) out = out.slice(0, start) + text + out.slice(end);
  return { document: out, missing };
}
