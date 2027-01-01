// Mapping checks (docs/lint-rules.md, "Mapping checks"): whether a model explains the traffic it was made from. They
// show that a mapping is wrong, never that it is right: what a request means, no check can tell.
import {
  AMBIENT_HEADERS,
  canonicalJson,
  capturedRequest,
  carriesDiscriminator,
  classifyResult,
  entriesOf,
  evaluateCriteria,
  graphqlBatch,
  graphqlDocumentHash,
  headerValue,
  inferPathTemplate,
  interactionSignature,
  isCompleteDiscriminator,
  matchPathTemplate,
  matchesPattern,
  multipartParts,
  normalizeContentType,
  normalizeGraphqlDocument,
  normalizePathTemplate,
  readGraphql,
  readInputs,
  readSoap,
  requestParameters,
  scopeDecisions,
  scopeFromExchange,
  shapeMismatches,
  type CapturedRequest,
  type Discriminator,
  type Exchange,
  type Graph,
  type GraphqlCall,
  type GraphqlRepresentation,
  type HttpParameter,
  type Input,
  type Interaction,
  type Interface,
  type JsonValue,
  type Observation,
  type Shape,
  type SoapCall,
  type SoapRepresentation,
  type TargetScope,
} from "@wasms/core";
import { materializeInteraction, type RequestTemplate } from "./index.js";

export type MappingRule = "WASMS-M002" | "WASMS-M003" | "WASMS-M004" | "WASMS-M005" | "WASMS-M006" | "WASMS-M007";

export const MAPPING_RULES: Record<MappingRule, { title: string; level: "error" | "warning" }> = {
  "WASMS-M002": { title: "Exchange belongs to no Interaction, or to several", level: "error" },
  "WASMS-M003": { title: "Part of a request is not modelled", level: "error" },
  "WASMS-M004": { title: "Request cannot be rebuilt from the model", level: "error" },
  "WASMS-M005": { title: "Response signature does not tell results apart", level: "warning" },
  "WASMS-M006": { title: "One Interaction may hold several operations", level: "warning" },
  "WASMS-M007": { title: "Several Interactions may be one", level: "warning" },
};

export interface MappingProblem {
  rule: MappingRule;
  level: "error" | "warning";
  message: string;
  interaction?: string;
  /** The name of the Interaction. */
  name?: string;
  /** The exchanges that show it, by hash. */
  exchanges: string[];
}

export interface MappingReport {
  /** Exchanges from captures. Those recorded in other ways can be malformed on purpose, and are left out. */
  exchanges: number;
  /** Those without an error. */
  passed: number;
  /** Those whose request body is not stored in full, so that it cannot be compared. */
  notChecked: number;
  /** Requests that were decided not to be part of the application. They are in no other number. */
  skipped: Array<{ request: string; reason: string; exchanges: number }>;
  /** Values that Observations leave out and their exchanges hold, such as passwords, by Interaction name and parameter. */
  leftOut: string[];
  /** One entry per kind of problem and Interaction, errors first. */
  problems: MappingProblem[];
}

const fromCapture = (e: Exchange) => /^wasms import /.test(e.source ?? "");
/** The request that opened a WebSocket. Its Interactions are messages, which these checks do not read. */
const isSocket = (e: Exchange) => /^wss?:/i.test(e.entry.request.url) || e.entry._resourceType === "websocket";
const incomplete = (e: Exchange) => [e.truncated ?? []].flat().some((t) => t.part === "request-body") || (!!e.entry.request.postData && e.entry.request.postData.text === undefined && !!e.bodyOmitted);

interface Read {
  exchange: Exchange;
  request: CapturedRequest;
  url: URL;
  graphql?: GraphqlCall;
  /** Identify a GraphQL operation without a name: its hash, and its document whatever the values in it. */
  documentHash?: string;
  document?: string;
}

interface Match {
  interaction: Interaction;
  iface: Interface;
  /** The path below the Target Scope's base URL. */
  path: string;
}

export async function checkMapping(graph: Graph, exchanges: Iterable<Exchange>): Promise<MappingReport> {
  const problems = new Map<string, MappingProblem>();
  const failed = new Set<string>();
  const add = (rule: MappingRule, message: string, hashes: string[], interaction?: Interaction) => {
    const { level } = MAPPING_RULES[rule];
    const key = `${rule} ${interaction?.id ?? ""} ${message}`;
    const have = problems.get(key) ?? problems.set(key, { rule, level, message, ...(interaction ? { interaction: interaction.id, ...(interaction.name ? { name: interaction.name } : {}) } : {}), exchanges: [] }).get(key)!;
    for (const h of hashes) {
      if (!have.exchanges.includes(h)) have.exchanges.push(h);
      if (level === "error") failed.add(h);
    }
  };

  const linked = new Map<string, Set<string>>(); // exchange hash -> Interactions with an Observation of it
  for (const i of graph.interactions) for (const o of i.observations ?? []) for (const e of o.evidence ?? []) linked.set(e.ref, (linked.get(e.ref) ?? new Set()).add(i.id));
  const sessionHeaders = sessionNames(graph, "header");
  const sessionQuery = sessionNames(graph, "query");

  const all = new Map<string, Exchange>();
  for (const e of exchanges) if (fromCapture(e) && !isSocket(e)) all.set(e.hash, e);
  const members = new Map<Interaction, Read[]>();
  const skipped = new Map<object, MappingReport["skipped"][number]>();
  const leftOut = new Set<string>();
  let notChecked = 0;
  const documents = new Map<string, string>();
  const normal = (document: string) => documents.get(document) ?? documents.set(document, normalizeGraphqlDocument(document)).get(document)!;
  for (const exchange of all.values()) {
    const request = capturedRequest(exchange.entry);
    const { hash } = exchange;
    if (!URL.canParse(request.url)) {
      add("WASMS-M002", "The address of a request is not a URL", [hash]);
      continue;
    }
    const at = addressOf(graph, request.url);
    const { skip, noFit } = scopeDecisions(at?.scope);
    const ignored = at && skip.find((d) => matchesPattern(d, request.method, at.path));
    if (ignored) {
      const have = skipped.get(ignored) ?? skipped.set(ignored, { request: `${ignored.method ?? "any method"} ${at.scope.baseUrl!.replace(/\/$/, "")}${ignored.path}`, reason: ignored.reason, exchanges: 0 }).get(ignored)!;
      have.exchanges++;
      continue;
    }
    const unfit = at && noFit.find((d) => matchesPattern(d, request.method, at.path));
    if (unfit) {
      add("WASMS-M002", `${request.method} ${new URL(request.url).pathname} fits no protocol (the closest is ${unfit.closest}): ${unfit.reason}`, [hash]);
      continue;
    }
    if (incomplete(exchange)) {
      notChecked++;
      continue;
    }
    // Each operation of a batch has an Interaction of its own, and is compared as if it was sent alone.
    const batch = graphqlBatch(exchange.entry);
    for (const [n, entry] of (batch ?? [exchange.entry]).entries()) {
      const part = batch ? { ...exchange, entry } : exchange;
      if (batch && !readGraphql(capturedRequest(entry))) add("WASMS-M002", `${request.method} ${new URL(request.url).pathname}: operation ${n + 1} of a batch of ${batch.length} cannot be read`, [hash]);
      else await place(part, capturedRequest(entry));
    }
  }

  async function place(exchange: Exchange, request: CapturedRequest): Promise<void> {
    const { hash } = exchange;
    const graphql = readGraphql(request);
    const read: Read = { exchange, request, url: new URL(request.url), ...(graphql ? { graphql } : {}) };
    if (graphql) {
      const documentHash = graphql.persistedHash ?? (graphql.document ? await graphqlDocumentHash(graphql.document) : undefined);
      if (documentHash) read.documentHash = documentHash;
      if (graphql.document && !graphql.operationName) read.document = normalizeGraphqlDocument(graphql.document);
    }
    const matches = matchesOf(graph, read, linked.get(hash), normal);
    if (matches.length !== 1) {
      const what = `${request.method} ${read.url.pathname}${graphql ? ` (${graphql.operationType} ${graphql.operationName ?? "without a name"})` : ""}`;
      if (!matches.length) add("WASMS-M002", `${what} belongs to no Interaction`, [hash]);
      else add("WASMS-M002", `${what} belongs to ${matches.map((m) => `${m.interaction.name} (${m.interaction.id})`).join(" and to ")}`, [hash]);
      return;
    }
    const match = matches[0]!;
    const { interaction, path } = match;
    members.set(interaction, [...(members.get(interaction) ?? []), read]);

    // 3. everything that was sent is modelled, and fits
    const missing = notModelled(interaction, read, path, sessionHeaders, sessionQuery);
    for (const m of missing) add("WASMS-M003", `Not modelled: ${m}`, [hash], interaction);
    const inputs = readInputs(interaction, request, path);
    const status = exchange.entry.response?.status ?? 0;
    // Values that the server refused say little about what a parameter takes.
    if (status > 0 && status < 400 && !["invalid", "error"].includes(classifyResult(graph, interaction, exchange.entry).disposition))
      for (const m of misfits(graph, interaction, inputs)) add("WASMS-M003", m, [hash], interaction);

    // 4. the model gives the request back
    if (!missing.length) for (const d of differences(graph, interaction, read, inputs)) add(d.rule, d.message, [hash], interaction);
  }

  for (const [interaction, reads] of members) {
    for (const o of interaction.observations ?? []) {
      const ref = (o.evidence?.find((e) => e.role === "first") ?? o.evidence?.[0])?.ref;
      // A batch can call the operation several times. The Observation is about one of them, and nothing says which.
      const compared = reads.filter((r) => r.exchange.hash === ref).map((r) => {
        const found: Array<Parameters<Add>> = [];
        const left = new Set<string>();
        compareObservation(graph, interaction, o, r, (...problem) => void found.push(problem), left);
        return { found, left };
      });
      const best = compared.find((c) => !c.found.length) ?? compared[0];
      for (const problem of best?.found ?? []) add(...problem);
      for (const l of best?.left ?? []) leftOut.add(l);
    }
    checkSignatures(interaction, all, add);
    checkMerged(interaction, reads, add);
  }
  checkSplit(graph, members, add);

  const order = (p: MappingProblem) => (p.level === "error" ? 0 : 1);
  const left = all.size - [...skipped.values()].reduce((n, s) => n + s.exchanges, 0);
  return {
    exchanges: left,
    passed: left - notChecked - failed.size,
    notChecked,
    skipped: [...skipped.values()],
    leftOut: [...leftOut],
    problems: [...problems.values()].sort((a, b) => order(a) - order(b) || a.rule.localeCompare(b.rule) || b.exchanges.length - a.exchanges.length),
  };
}

/** The Target Scope that a URL belongs to, the one with the longest base URL, and the path below that. */
export function addressOf(graph: Graph, url: string): { scope: TargetScope; path: string } | undefined {
  // A WebSocket belongs to the pages of its host.
  const bare = url.split(/[?#]/)[0]!.replace(/^ws(s?:)/i, "http$1");
  let best: { scope: TargetScope; path: string } | undefined;
  for (const scope of graph.targetScopes) {
    const base = scope.baseUrl?.replace(/\/$/, "");
    if (!base || (bare !== base && !bare.startsWith(`${base}/`)) || (best && best.scope.baseUrl!.replace(/\/$/, "").length >= base.length)) continue;
    best = { scope, path: bare.slice(base.length) || "/" };
  }
  return best;
}

/** The headers or query parameters that carry a session or a token that goes with it. Auth Schemes and States model them. */
function sessionNames(graph: Graph, location: "header" | "query"): Set<string> {
  const names = new Set<string>();
  for (const s of graph.authSchemes) {
    for (const id of s.sessionIdentifiers ?? []) if (id.location === location) names.add(id.name.toLowerCase());
    for (const t of s.companionTokens ?? []) for (const p of [t.sendAs, ...(t.alsoAcceptedAs ?? [])]) if (p.location === location) names.add(p.name.toLowerCase());
  }
  for (const s of graph.states) for (const i of s.request?.inputs ?? []) if (i.location === location) names.add((i.name ?? i.parameter ?? "").toLowerCase());
  return names;
}

// ----- 2. which Interaction an exchange belongs to -----

type HttpRepresentation = { method?: string; path?: string; requestContentType?: string; discriminator?: Discriminator; parameters?: HttpParameter[] };

/** The Interactions that a request fits equally well. */
function matchesOf(graph: Graph, read: Read, linked: Set<string> | undefined, normal: (document: string) => string): Match[] {
  const { request, url, graphql } = read;
  const found: Array<Match & { rank: number }> = [];
  const soap = readSoap(request);
  for (const scope of graph.targetScopes) {
    const base = scope.baseUrl && URL.canParse(scope.baseUrl) ? new URL(scope.baseUrl) : undefined;
    if (!base || base.origin !== url.origin) continue;
    const prefix = base.pathname.replace(/\/$/, "");
    if (prefix && url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) continue;
    const path = url.pathname.slice(prefix.length) || "/";
    const scaffold = requestParameters(request, path);
    for (const iface of graph.interfacesOn(scope.id)) {
      for (const interaction of graph.interactionsOf(iface.id)) {
        const own = { interaction, iface, path };
        if (interaction.protocol === "graphql") {
          const rep = interaction.representation as GraphqlRepresentation;
          if (!graphql || normalizePathTemplate(rep.path) !== normalizePathTemplate(path)) continue;
          const same = (!graphql.document && rep.documentHash === read.documentHash) || (graphql.operationName ? rep.operationName === graphql.operationName && (!graphql.document || rep.operationType === graphql.operationType) : !rep.operationName && (rep.documentHash === read.documentHash || (!!read.document && !!rep.document && normal(rep.document) === read.document)));
          if (same) found.push({ ...own, rank: Infinity });
        } else if (interaction.protocol === "soap") {
          const rep = interaction.representation as SoapRepresentation;
          if (soap && interactionSignature(interaction) === interactionSignature({ protocol: "soap", representation: { ...rep, path, soapAction: soap.soapAction, operation: soap.operation, namespace: soap.namespace } })) found.push({ ...own, rank: Infinity });
        } else if (interaction.protocol === "rest" || interaction.protocol === "document") {
          const rep = interaction.representation as HttpRepresentation;
          if (!rep.path || rep.method?.toUpperCase() !== request.method) continue;
          const at = matchPathTemplate(rep.path.split("?")[0]!, path);
          if (!at) continue;
          const chosen = isCompleteDiscriminator(rep.discriminator);
          if (chosen && !carriesDiscriminator(request, rep.discriminator!)) continue;
          const type = normalizeContentType(rep.requestContentType);
          if (type && scaffold.requestContentType && type !== scaffold.requestContentType) continue;
          // The most literal path wins, then a discriminator, then the one that says what kind of body is sent.
          found.push({ ...own, rank: prefix.length + at.literals + (chosen ? 0.5 : 0) + (type === scaffold.requestContentType ? 0.25 : 0) });
        }
      }
    }
  }
  // An operation of a GraphQL or SOAP API that a REST Interaction for the whole address also covers belongs to two.
  const operations = found.filter((m) => m.rank === Infinity);
  if (operations.length) return [...operations, ...found.filter((m) => m.rank !== Infinity && !(m.interaction.representation as HttpRepresentation).discriminator)];
  const best = Math.max(...found.map((m) => m.rank));
  let top = found.filter((m) => m.rank === best);
  // One address can answer with a page and with data. The Observation says which it was, or else the answer does.
  if (top.length > 1 && new Set(top.map((m) => m.interaction.protocol)).size > 1) {
    const observed = top.filter((m) => linked?.has(m.interaction.id));
    const page = /html/i.test(read.exchange.entry.response?.content?.mimeType ?? headerValue(read.exchange.entry.response?.headers, "content-type") ?? "");
    top = observed.length ? observed : top.filter((m) => (m.interaction.protocol === "document") === page);
  }
  return top;
}

// ----- 3. what the model leaves out -----

const pointerCovers = (pointer: string, at: string) => pointer === "" || pointer === "/" || at === pointer || at.startsWith(`${pointer}/`);

/** The parts of a JSON value that no pointer covers, by pointer. */
function uncovered(value: unknown, at: string, pointers: string[]): string[] {
  if (pointers.some((p) => pointerCovers(p, at))) return [];
  const inside = pointers.some((p) => p.startsWith(`${at}/`));
  if (!inside || !value || typeof value !== "object") return [at];
  return Object.entries(value).flatMap(([k, v]) => uncovered(v, `${at}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`, pointers));
}

const isAmbient = (name: string, session: Set<string>) => AMBIENT_HEADERS.has(name) || name.startsWith("x-forwarded") || name.startsWith(":") || session.has(name);

function notModelled(interaction: Interaction, read: Read, path: string, sessionHeaders: Set<string>, sessionQuery: Set<string>): string[] {
  const { request, url, graphql } = read;
  const missing: string[] = [];
  const rep = interaction.representation as HttpRepresentation & GraphqlRepresentation & SoapRepresentation;
  const http: Array<Pick<HttpParameter, "name" | "in" | "bodyPath" | "repeatable">> =
    interaction.protocol === "graphql" ? (rep.headers ?? []) : interaction.protocol === "soap" ? (rep.parameters as unknown as SoapRepresentation["parameters"] ?? []).filter((p) => p.in === "http-header").map((p) => ({ name: p.elementPath ?? p.name, in: "header" as const })) : [...(rep.parameters ?? [])];
  if (isCompleteDiscriminator(rep.discriminator)) http.push({ name: rep.discriminator.nameOrPath, in: rep.discriminator.in, bodyPath: rep.discriminator.nameOrPath });

  const headers = new Set(http.filter((p) => p.in === "header").map((p) => p.name.toLowerCase()));
  for (const name of new Set(request.headers.map((h) => h.name.toLowerCase())))
    if (!headers.has(name) && !isAmbient(name, sessionHeaders) && !(interaction.protocol === "soap" && name === "soapaction")) missing.push(`header ${request.headers.find((h) => h.name.toLowerCase() === name)!.name}`);

  const inPath = new URLSearchParams(rep.path?.split("?")[1] ?? "");
  const graphqlInQuery = graphql && request.method === "GET" ? ["query", "variables", "operationName", "extensions"] : [];
  for (const name of new Set(url.searchParams.keys())) {
    if (graphqlInQuery.includes(name) || inPath.has(name) || sessionQuery.has(name.toLowerCase())) continue;
    const have = http.find((p) => p.in === "query" && p.name === name);
    if (!have) missing.push(`query parameter ${name}`);
    else if (!have.repeatable && url.searchParams.getAll(name).length > 1) missing.push(`query parameter ${name} is sent more than once, but is not repeatable`);
  }

  if (interaction.protocol === "graphql") {
    if (!graphql) return missing;
    const pointers = (rep.variables ?? []).map((v) => v.path ?? `/${v.name.replace(/~/g, "~0").replace(/\//g, "~1")}`);
    for (const v of graphql.variables) if (v.value !== undefined) missing.push(...uncovered(v.value, `/${v.name.replace(/~/g, "~0").replace(/\//g, "~1")}`, pointers).map((p) => `variable ${p.slice(1)}`));
    for (const a of graphql.arguments)
      if (!(rep.arguments ?? []).some((x) => x.fieldPath === a.fieldPath && x.argument === a.argument && (x.valuePath || "") === (a.valuePath || ""))) missing.push(`argument ${a.fieldPath}(${a.argument}${a.valuePath ?? ""})`);
    return [...missing, ...graphql.unknown.map((u) => `member ${u}`)];
  }
  if (interaction.protocol === "soap") {
    const parameters = (rep.parameters ?? []) as unknown as NonNullable<SoapRepresentation["parameters"]>;
    for (const part of readSoap(request, rep.namespaces)?.parts ?? []) {
      const where = part.in === "soap-header" ? "header element" : "element";
      const have = parameters.find((p) => p.in === part.in && [p.elementPath ?? p.name].some((at) => at === part.elementPath || part.elementPath.startsWith(`${at}/`)));
      if (!have) missing.push(`${where} ${part.elementPath === "/" ? "text of the operation" : part.elementPath}`);
      else if (part.repeatable && !have.repeatable && (have.elementPath ?? have.name) === part.elementPath) missing.push(`${where} ${part.elementPath} is sent more than once, but is not repeatable`);
    }
    return missing;
  }

  if (!request.body) return missing;
  const inBody = http.filter((p) => p.in === "body");
  const whole = inBody.some((p) => !p.bodyPath || p.bodyPath === "/");
  if (whole) return missing;
  const sent = requestParameters(request, path).parameters.filter((p) => p.in === "body");
  if (!sent.length) {
    const empty = /^\s*(\{\s*\})?\s*$/.test(request.body);
    if (!empty) missing.push(`the body (${normalizeContentType(headerValue(request.headers, "content-type")) ?? "without a type"})`);
    return missing;
  }
  const body = /json/i.test(headerValue(request.headers, "content-type") ?? "") ? (json(request.body) as Record<string, unknown>) : undefined;
  for (const p of sent) {
    if (body) {
      const pointers = inBody.map((q) => (q.bodyPath!.startsWith("/") ? q.bodyPath! : `/${q.bodyPath}`));
      missing.push(...uncovered(body[p.name], p.bodyPath!, pointers).map((at) => `body field ${at.slice(1)}`));
      continue;
    }
    const have = inBody.find((q) => (q.bodyPath ?? q.name) === p.name);
    if (!have) missing.push(`body field ${p.name}`);
    else if (p.repeatable && !have.repeatable) missing.push(`body field ${p.name} is sent more than once, but is not repeatable`);
  }
  return missing;
}

type AnyParameter = { name: string; shape?: Shape; shapeRef?: string; repeatable?: boolean };

function parametersByName(interaction: Interaction): Map<string, AnyParameter> {
  const rep = interaction.representation as HttpRepresentation & GraphqlRepresentation;
  return new Map([...(rep.headers ?? []), ...(rep.arguments ?? []), ...(rep.variables ?? []), ...(rep.parameters ?? [])].map((p) => [p.name, p as AnyParameter]));
}

function misfits(graph: Graph, interaction: Interaction, inputs: Input[]): string[] {
  const parameters = parametersByName(interaction);
  const out = new Set<string>();
  for (const i of inputs) {
    const p = parameters.get(i.parameter!);
    const shape = p?.shape ?? (p?.shapeRef ? (graph.get(p.shapeRef) as Shape | undefined) : undefined);
    if (!shape) continue;
    const value = i.literal as JsonValue;
    for (const v of p!.repeatable && Array.isArray(value) ? value : [value]) {
      // The place in a list says nothing about the Shape.
      for (const m of shapeMismatches(graph, shape, v)) out.add(`${i.parameter}${m.path.replace(/\/\d+(?=\/|$)/g, "/*")} does not fit its Shape: ${m.reason}`);
      for (const at of unnamed(graph, shape, v)) out.add(`Not modelled: ${i.parameter}${at}, which its Shape does not name`);
    }
  }
  return [...out];
}

/** Members of JSON objects that the Shape does not name, by pointer. A Shape without any members says nothing about them. */
function unnamed(graph: Graph, shape: Shape, value: JsonValue, at = "", depth = 0): string[] {
  if (depth > 8 || shape.encodings?.length || !value || typeof value !== "object") return [];
  const resolve = (e: { shape?: Shape; shapeRef?: string } | undefined) => e?.shape ?? (e?.shapeRef ? (graph.get(e.shapeRef) as Shape | undefined) : undefined);
  if (Array.isArray(value)) {
    const items = shape.kind === "json-array" ? resolve(shape.items) : undefined;
    return items ? [...new Set(value.flatMap((v) => unnamed(graph, items, v, `${at}/*`, depth + 1)))] : [];
  }
  if (shape.kind !== "json-object" || !shape.properties?.length) return [];
  return Object.entries(value).flatMap(([k, v]) => {
    const p = shape.properties!.find((x) => x.key === k);
    const inner = resolve(p);
    return !p ? [`${at}/${k}`] : inner ? unnamed(graph, inner, v, `${at}/${k}`, depth + 1) : [];
  });
}

// ----- 4. rebuilding the request -----

/** An Interaction with only the parameters that a request carries, and their values. */
function filled(interaction: Interaction, inputs: Input[]): Interaction {
  const sent = new Set(inputs.map((i) => i.parameter));
  const rep = { ...(interaction.representation as unknown as Record<string, unknown>) };
  for (const key of ["parameters", "variables", "arguments", "headers"]) if (Array.isArray(rep[key])) rep[key] = (rep[key] as AnyParameter[]).filter((p) => sent.has(p.name));
  return { ...interaction, representation: rep as unknown as Interaction["representation"], observations: [{ id: "obs_check", inputs } as unknown as Observation] };
}

const pairs = (p: URLSearchParams) => canonicalJson([...p].map(([k, v]) => `${k}=${v}`).sort());

function json(text: string | undefined): JsonValue | undefined {
  try {
    return JSON.parse(text ?? "") as JsonValue;
  } catch {
    return undefined;
  }
}

function differences(graph: Graph, interaction: Interaction, read: Read, inputs: Input[]): Array<{ rule: MappingRule; message: string }> {
  const { request, url, graphql } = read;
  const out: Array<{ rule: MappingRule; message: string }> = [];
  const differs = (what: string) => void out.push({ rule: "WASMS-M004", message: `Rebuilt from the model, the request has ${what}` });
  let template: RequestTemplate;
  try {
    template = materializeInteraction(graph, filled(interaction, inputs), { observationId: "obs_check", children: false });
  } catch (err) {
    return [{ rule: "WASMS-M004", message: `The request cannot be rebuilt: ${(err as Error).message}` }];
  }
  const { request: rebuilt } = template;
  if (!URL.canParse(rebuilt.url)) return [{ rule: "WASMS-M004", message: "Rebuilt from the model, the request has no complete address" }];
  const to = new URL(rebuilt.url);
  // A slash at the end does not count, as for signatures: /orders and /orders/ are one Interaction.
  const segments = (u: URL) => canonicalJson(u.pathname.replace(/(.)\/$/, "$1").split("/").map(decoded));
  if (segments(url) !== segments(to)) differs("another path");
  const again: CapturedRequest = { method: rebuilt.method, url: rebuilt.url, headers: rebuilt.headers, ...(rebuilt.body ? { body: rebuilt.body.text } : {}) };
  // The model does not hold session values, so they are not in the rebuilt request.
  const unsent = new Set([...sessionNames(graph, "query")].filter((n) => ![...to.searchParams.keys()].some((k) => k.toLowerCase() === n)));
  const query = new URLSearchParams([...url.searchParams].filter(([k]) => !unsent.has(k.toLowerCase())));

  for (const h of rebuilt.headers) {
    const name = h.name.toLowerCase();
    if (name === "content-type" || name === "cookie" || name === "soapaction") continue;
    if (headerValue(request.headers, name) !== h.value) differs(`another value for the header ${h.name}`);
  }

  if (interaction.protocol === "graphql" && graphql) {
    const other = readGraphql(again);
    if (!other) return [...out, { rule: "WASMS-M004", message: "Rebuilt from the model, the request holds no GraphQL operation" }];
    // GraphQL over GET and over POST is the same operation.
    if (request.method === rebuilt.method && request.method === "POST" && pairs(query) !== pairs(to.searchParams)) differs("another query string");
    const variables = (c: GraphqlCall) => canonicalJson(Object.fromEntries(c.variables.flatMap((v) => (v.value === undefined ? [] : [[v.name, v.value]]))));
    if (variables(graphql) !== variables(other)) differs("other variables");
    if (graphql.document && other.document) {
      if (normalizeGraphqlDocument(graphql.document) !== normalizeGraphqlDocument(other.document)) out.push({ rule: "WASMS-M006", message: "Requests with this operation name ask for different fields. The model holds one document." });
      else if (canonicalJson(graphql.arguments as unknown as JsonValue) !== canonicalJson(other.arguments as unknown as JsonValue)) differs("other values in the document");
    } else if (graphql.persistedHash && other.persistedHash && graphql.persistedHash !== other.persistedHash) out.push({ rule: "WASMS-M006", message: "Requests with this operation name have different document hashes. The model holds one." });
    return out;
  }
  if (request.method !== rebuilt.method.toUpperCase()) differs(`the method ${rebuilt.method}`);
  if (pairs(query) !== pairs(to.searchParams)) differs("another query string");

  if (interaction.protocol === "soap") {
    const rep = interaction.representation as SoapRepresentation;
    const [a, b] = [readSoap(request, rep.namespaces), readSoap(again, rep.namespaces)];
    if (!b) differs("no SOAP operation");
    else if (a && envelopeOf(a) !== envelopeOf(b)) differs("other elements in the envelope");
    return out;
  }
  const type = normalizeContentType(headerValue(request.headers, "content-type"));
  if (!request.body && !again.body) return out;
  if (request.body && type && type !== normalizeContentType(headerValue(again.headers, "content-type") ?? type)) differs(`the content type ${headerValue(again.headers, "content-type")}`);
  const parts = multipartParts(request);
  let same: boolean;
  if (parts) {
    // Observations do not hold the contents of files.
    const text = (list: typeof parts) => canonicalJson(list.filter((p) => p.filename === undefined).map((p) => `${p.name}=${p.value}`).sort());
    same = text(parts) === text(multipartParts(again) ?? []);
  } else if (type === "application/x-www-form-urlencoded") same = pairs(new URLSearchParams(request.body)) === pairs(new URLSearchParams(again.body));
  else {
    const [a, b] = [json(request.body), json(again.body)];
    same = a !== undefined ? canonicalJson(a) === canonicalJson(b ?? (canonicalJson(a) === "{}" ? {} : null)) : (request.body ?? "") === (again.body ?? "");
  }
  if (!same) differs("another body");
  return out;
}

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** What a SOAP call says, whatever its prefixes, its layout and the order of different elements. */
const envelopeOf = (c: SoapCall) =>
  canonicalJson([c.soapVersion, c.soapAction ?? "", c.namespace, c.operation, c.elementForm ?? "", c.parts.map((p) => canonicalJson([p.in, p.elementPath, p.value])).sort()]);

/** Whether an Observation's literal inputs are what its exchange sent. */
function compareObservation(graph: Graph, interaction: Interaction, o: Observation, read: Read, add: (rule: MappingRule, message: string, hashes: string[], i?: Interaction) => void, leftOut: Set<string>): void {
  const iface = graph.interfaceOf(interaction);
  const scope = iface && graph.targetScopeOf(iface);
  const base = scope?.baseUrl ? new URL(scope.baseUrl).pathname.replace(/\/$/, "") : "";
  const sent = new Map(readInputs(interaction, read.request, read.url.pathname.slice(base.length) || "/").map((i) => [i.parameter!, i.literal as JsonValue]));
  const recorded = new Map((o.inputs ?? []).filter((i) => i.parameter).map((i) => [i.parameter!, i]));
  for (const [name, input] of recorded) {
    if (input.literal === undefined) continue;
    const value = sent.get(name);
    if (value === undefined) add("WASMS-M004", `${o.name ?? o.id} gives ${name} a value, but its exchange does not send it`, [read.exchange.hash], interaction);
    else {
      const lost: string[] = [];
      if (!within(input.literal as JsonValue, value, name, lost)) add("WASMS-M004", `${o.name ?? o.id} gives ${name} another value than its exchange sends`, [read.exchange.hash], interaction);
      for (const l of lost) leftOut.add(`${interaction.name}: ${l}`);
    }
  }
  for (const name of sent.keys()) if (!recorded.has(name)) leftOut.add(`${interaction.name}: ${name}`);
  for (const p of multipartParts(read.request) ?? []) if (p.filename !== undefined) leftOut.add(`${interaction.name}: ${p.name} (file)`);
}

/** Whether `part` is `whole`, except for members that it leaves out. In requests outside JSON, a number is its text. */
function within(part: JsonValue, whole: JsonValue, at: string, lost: string[]): boolean {
  if (part && whole && typeof part === "object" && typeof whole === "object" && Array.isArray(part) === Array.isArray(whole)) {
    if (Array.isArray(part)) return part.length === (whole as JsonValue[]).length && part.every((v, n) => within(v, (whole as JsonValue[])[n]!, `${at}/${n}`, lost));
    const [a, b] = [part as Record<string, JsonValue>, whole as Record<string, JsonValue>];
    for (const k of Object.keys(b)) if (!Object.hasOwn(a, k)) lost.push(`${at}/${k}`);
    return Object.keys(a).every((k) => Object.hasOwn(b, k) && within(a[k]!, b[k]!, `${at}/${k}`, lost));
  }
  return canonicalJson(part) === canonicalJson(whole) || (typeof part !== "object" && typeof whole !== "object" && String(part) === String(whole));
}

// ----- 5 to 7. warnings -----

type Add = (rule: MappingRule, message: string, hashes: string[], i?: Interaction) => void;

function checkSignatures(interaction: Interaction, exchanges: Map<string, Exchange>, add: Add): void {
  const observations = interaction.observations ?? [];
  /** Whether the signature holds for the exchange: of a batch, for one of the calls of the operation, or for every one. */
  const holds = (o: Observation, e: Exchange, calls: "some" | "every") => {
    try {
      const entries = entriesOf(interaction, e.entry);
      return entries.length > 0 && entries[calls]((entry) => evaluateCriteria(o.response!.signature!, scopeFromExchange(entry)).matched);
    } catch {
      return undefined; // the linter reports a signature that does not parse
    }
  };
  const evidence = (o: Observation) => (o.evidence ?? []).flatMap((e) => exchanges.get(e.ref) ?? []);
  for (const o of observations) {
    if (!o.response?.signature?.length) continue;
    const own = evidence(o).filter((e) => holds(o, e, "some") === false);
    if (own.length) add("WASMS-M005", `The signature of ${o.name ?? o.id} does not match its own exchange`, own.map((e) => e.hash), interaction);
    for (const other of observations) {
      if (other === o || !o.disposition || !other.disposition || other.disposition === o.disposition) continue;
      const loose = evidence(other).filter((e) => holds(o, e, "every"));
      if (loose.length) add("WASMS-M005", `The signature of ${o.name ?? o.id} (${o.disposition}) also matches ${other.name ?? other.id} (${other.disposition})`, loose.map((e) => e.hash), interaction);
    }
  }
}

/** Fields that applications with one address for everything name the operation in. */
const OPERATION_FIELD = /^(action|method|op|operation|command|cmd|func|function|fn|do|task|event|verb)$/i;

function checkMerged(interaction: Interaction, reads: Read[], add: Add): void {
  if (interaction.protocol !== "rest" && interaction.protocol !== "document") return;
  const hashes = reads.map((r) => r.exchange.hash);
  const operations = new Set(reads.flatMap((r) => (r.graphql ? [r.graphql.operationName ?? r.documentHash ?? ""] : [readSoap(r.request)?.operation ?? []].flat())));
  if (operations.size) {
    add("WASMS-M006", `Its requests call ${operations.size} ${reads.some((r) => r.graphql) ? "GraphQL" : "SOAP"} operation${operations.size === 1 ? "" : "s"}, but it is modelled as ${interaction.protocol}`, hashes, interaction);
    return;
  }
  const rep = interaction.representation as HttpRepresentation;
  const sent = reads.map((r) => new Map(requestParameters(r.request, "/").parameters.filter((p) => p.in === "query" || p.in === "body").map((p) => [p.name, p])));
  if (!isCompleteDiscriminator(rep.discriminator)) {
    for (const field of new Set(sent.flatMap((m) => [...m.keys()]).filter((k) => OPERATION_FIELD.test(k)))) {
      const parameter = [...sent].find((m) => m.has(field))!.get(field)!;
      const values = new Set(reads.flatMap((r) => readInputs({ protocol: "rest", representation: { method: r.request.method, path: "/", parameters: [parameter] } }, r.request, "/").map((i) => i.literal)));
      if (values.size > 1 && [...values].every((v) => typeof v === "string" && /^[A-Za-z][\w.:-]*$/.test(v)))
        add("WASMS-M006", `The ${parameter.in === "query" ? "query parameter" : "body field"} ${field} has ${values.size} values (${[...values].slice(0, 4).join(", ")}${values.size > 4 ? ", …" : ""}) and may say which operation is meant. A discriminator would tell them apart.`, hashes, interaction);
    }
  }
  // Bodies that share no field with any of the others.
  const bodies = reads.flatMap((r, n) => {
    const names = [...sent[n]!.values()].filter((p) => p.in === "body").map((p) => p.name);
    return names.length ? [{ hash: r.exchange.hash, names }] : [];
  });
  const groups: Array<{ names: Set<string>; hashes: string[] }> = [];
  for (const b of bodies) {
    const joined = groups.filter((g) => b.names.some((name) => g.names.has(name)));
    const group = { names: new Set([...b.names, ...joined.flatMap((g) => [...g.names])]), hashes: [b.hash, ...joined.flatMap((g) => g.hashes)] };
    for (const g of joined) groups.splice(groups.indexOf(g), 1);
    groups.push(group);
  }
  if (groups.length > 1) add("WASMS-M006", `Its requests have ${groups.length} kinds of body without a field in common: ${groups.slice(0, 3).map((g) => [...g.names].slice(0, 3).join(", ")).join(" / ")}`, groups.flatMap((g) => g.hashes), interaction);
}

function checkSplit(graph: Graph, members: Map<Interaction, Read[]>, add: Add): void {
  const groups = new Map<string, Interaction[]>();
  for (const i of members.keys()) {
    const rep = i.representation as HttpRepresentation;
    if ((i.protocol !== "rest" && i.protocol !== "document") || !rep.path) continue;
    const signature = interactionSignature({ protocol: i.protocol, representation: { ...rep, path: inferPathTemplate(rep.path).template } as unknown as Interaction["representation"] });
    const key = `${i.interfaceRef} ${signature}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const shown = list.slice(0, 3).map((i) => `${i.name} (${i.id})`);
    add("WASMS-M007", `${shown.join(", ")}${list.length > 3 ? ` and ${list.length - 3} more` : ""} differ only in a value in the path that looks like an identifier`, list.flatMap((i) => members.get(i)!.map((r) => r.exchange.hash)));
  }
}

/** A report as lines of text: what passed, and then the problems. */
export function describeMapping(report: MappingReport, limit = Infinity): string[] {
  const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  const lines = report.skipped.map((s) => `skipped: ${s.request}, ${plural(s.exchanges, "exchange")}: ${s.reason}`);
  if (!report.exchanges) return [...lines, "mapping: no captured exchanges to check"];
  lines.push(`mapping: ${report.passed} of ${plural(report.exchanges, "exchange")} pass${report.notChecked ? `, ${report.notChecked} not checked because the stored body is cut` : ""}`);
  if (report.leftOut.length) lines.push(`left out of Observations: ${report.leftOut.slice(0, 5).join("; ")}${report.leftOut.length > 5 ? ` and ${report.leftOut.length - 5} more` : ""}`);
  for (const p of report.problems.slice(0, limit)) {
    const name = p.interaction ? `${p.name ?? p.interaction}: ` : "";
    lines.push(`${p.level}  ${p.rule}  ${name}${p.message} (${plural(p.exchanges.length, "exchange")}, such as ${p.exchanges[0]!.slice(0, 19)}…)`);
  }
  if (report.problems.length > limit) lines.push(`and ${report.problems.length - limit} more`);
  return lines;
}
