// Turns captured traffic into model documents (notes/m5-plan.md, "Importers").
// planImport is pure: it reads the current documents and the HAR entries and
// returns the documents to write and the exchanges to store, so the same plan
// can be applied to a store as one changeset or written to a folder.
import {
  Graph,
  IMPORT_EXTENSION,
  canonicalJson,
  capturedRequest,
  carriesDiscriminator,
  classifyResult,
  decidedOperation,
  decidedSegments,
  effectiveMethod,
  dispositionForStatus,
  findInteraction,
  hashText,
  graphqlBatch,
  headerValue,
  inferPathTemplate,
  interactionSignature,
  isStaticContentType,
  jsonRpcMethod,
  matchesPattern,
  methodOverride,
  matchPathTemplate,
  newId,
  normalizePathTemplate,
  normalizeContentType,
  proposeResponseSignature,
  readGraphql,
  readInputs,
  readSoap,
  requestParameters,
  safetyForMethod,
  schemaUrl,
  scopeDecisions,
  toExchange,
  type Application,
  type AuthScheme,
  type CapturedRequest,
  type Criterion,
  type Discriminator,
  type Disposition,
  type Exchange,
  type GraphqlRepresentation,
  type HarEntry,
  type HarHeader,
  type HttpParameter,
  type Input,
  type Interaction,
  type Interface,
  type JsonValue,
  type Observation,
  type Principal,
  type Protocol,
  type Provenance,
  type Shape,
  type State,
  type TargetScope,
  type WasmsDocument,
  type WebsocketRepresentation,
} from "@wasms/core";
import { addressOf, checkMapping, type MappingReport } from "@wasms/materialize";
import { pageToken } from "./csrf.js";
import { inferOperations, operationsNote } from "./infer-operation.js";
import { NOT_FOUND, combineInteractions, fromTraffic, nameWords, untouched, withReplaced, wordValues } from "./combine.js";
import { findOperation, mergeOperation, operationOf, persistedOperations, resultCriteria, sentFields, withoutSecrets, type Operation } from "./operations.js";
import { mergeShapes, shapeOfValue } from "./shapes.js";
import { boundMessages, hasMessages, isKind, isSocket, mergeMessages, messageInputs, messageKinds, shapeOfAll, socketRepresentation } from "./socket.js";
import { collectIds, findPathWords, isWord, prefixOf, wordsIn, type NamedThings, type PathWords } from "./words.js";

export type ImportFormat = "har" | "burp";

export interface PlanOptions {
  format: ImportFormat;
  /** Keep requests for images, fonts, stylesheets, scripts and media. They are skipped by default. */
  keepStatic?: boolean;
  /**
   * Keep Interactions whose every request got a 404 or 410. By default they are left out, because a guess that finds
   * nothing is not a part of the application. One stays in any case when the answer may be about an id in its path.
   */
  keepNotFound?: boolean;
  /** Slug and name for a new Application, when the model has none yet. */
  slug?: string;
  name?: string;
  /** Where the traffic came from (a file name), recorded as provenance.sourceRef. */
  sourceRef?: string;
  /** The name of the State that sent each entry, by index, where the tool that recorded the traffic says so. */
  states?: ReadonlyArray<string | undefined>;
  /** The stored exchanges that the entries are of, in the same order. They are planned again as they are, with the State names they have. */
  stored?: ReadonlyArray<Exchange>;
  /**
   * How these exchanges were read before a decision changed the model. What a decision reads otherwise then moves, and
   * facts that somebody has worked on change too: the store asks a person where it has to.
   */
  before?: ReadonlyMap<string, Reading>;
  /** Only the readings are wanted: leaves the mapping unchecked. */
  unchecked?: boolean;
}

/** Where an exchange went: a State and an Interaction, by id when the model had them, and the disposition. */
export interface Reading {
  state: string;
  interaction: string;
  disposition: Disposition;
}

/** A session that no State is known for. */
export interface UnknownSession {
  /** The start of the hash of its value. */
  session: string;
  /** Where it is sent, such as `cookie sid`. */
  carriedBy: string;
  requests: number;
  /** An exchange that carries it. */
  exchange: string;
}

/** A header or query parameter that no Auth Scheme names, and that looks like it says who sends the request. */
export interface Credential {
  in: "header" | "query";
  name: string;
  requests: number;
  /** How many different values it has. */
  values: number;
  /** An exchange that carries it. */
  exchange: string;
}

export interface ImportReport {
  /** Entries in the file. */
  entries: number;
  /** Entries turned into exchanges and Observations. */
  imported: number;
  skipped: { static: number; other: number };
  /** Distinct exchanges (identical request and response pairs share one). */
  exchanges: number;
  created: Record<string, number>;
  updated: Record<string, number>;
  /** Documents that others replace: Interactions that turned out to be one, or several. */
  deleted: Record<string, number>;
  observations: { created: number; updated: number; unchanged: number };
  /** Imported entries by State name. */
  byState: Record<string, number>;
  /** Imported entries whose session matched no State. */
  unattributed: number;
  sessions: UnknownSession[];
  /** What may say who sends requests that count as Anonymous, the most frequent first. */
  credentials: Credential[];
  /** Entries stored but left out of the model, because they were decided not to be part of it or to fit no protocol. */
  leftOut: number;
  /** Notes for the person running the import, such as inferred Auth Schemes. */
  notes: string[];
  /** Whether the model explains the requests of this capture. */
  mapping: MappingReport;
}

export interface ImportPlan {
  /** Documents created or changed, in full. */
  documents: WasmsDocument[];
  /** Ids of documents to delete, because others in `documents` replace them. Nothing refers to them any more. */
  deleted: string[];
  exchanges: Exchange[];
  /** How each exchange was read, by hash. A GraphQL batch has one for each of its operations (`keysOf`). */
  readings: Map<string, Reading>;
  /** The same with the ids that the objects have in this plan. */
  placed: Map<string, Reading>;
  report: ImportReport;
}

/** Where the importer keeps what it needs again: the hashes of session values on a State, and words in paths that are values on a Target Scope. */
export const EXTENSION = IMPORT_EXTENSION;
interface ScopeExtension {
  /** By the path before them, in which every parameter is `{}`. */
  pathWords?: Record<string, string[]>;
}
interface StateExtension {
  sessionHashes?: string[];
}

const ANONYMOUS = "anonymous";
/** Names that say that nobody is signed in. `Public API user` and `GuestAdmin` are accounts, so the whole name counts. */
const ANONYMOUS_NAME = /^(anonymous|unauthenticated|logged[- ]?out|guest|public)$/i;
/** Words that say so inside the name of a State that the model describes without an account. */
const ANONYMOUS_WORD = /\b(anonymous|unauthenticated|logged[- ]?out)\b/i;
const NAMED = "named:";
const UNATTRIBUTED = "unattributed";
const STATIC_PATH = /\.(css|js|mjs|map|png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|woff2?|ttf|otf|eot|mp4|webm|ogg|mp3|wav|m4a|flac|mov|avi)$/i;
const API_SEGMENT = /^(api|rest|graphql|services?|rpc|v\d+(\.\d+)?)$/i;
const USER_FIELD = /^(e-?mail|user(-?name)?|user_name|login|account|principal)$/i;
const PASSWORD_FIELD = /^(pass(word)?|passwd|pwd|user_?pass(word)?)$/i;
const SECRET_INPUT = /pass(word|wd)?$|^pwd$|secret|token|otp|mfa|api[-_]?key|signature/i;
const LOGOUT_PATH = /(log|sign)[-_]?(out|off)(?![a-z])/i;
const SIGN_IN_PAGE = /(log|sign)[-_]?in(\.[a-z]+)?\/?$/i;
/** Requests that may sign in without a user name and a password: single sign-on, a code from a message. */
const OTHER_SIGN_IN = /(log|sign)[-_]?in|auth|sso|saml|oidc|callback|session|otp|2fa|mfa/i;
const SIGN_IN_ANSWER = /^(code|ticket|token|id_token|SAMLResponse)$/i;
/**
 * Whether the answer only sends the request on to the same address with a slash at its end, or without it.
 * Not one that sets a cookie: it may start or end a session, which the requests after it show only together with it.
 */
function onlyAddsSlash(raw: HarEntry, url: URL): boolean {
  const status = raw.response?.status ?? 0;
  if (![301, 302, 307, 308].includes(status)) return false;
  if (raw.response?.cookies?.length || raw.response?.headers?.some((h) => h.name.toLowerCase() === "set-cookie")) return false;
  const location = raw.response?.headers?.find((h) => h.name.toLowerCase() === "location")?.value ?? raw.response?.redirectURL;
  if (!location || !URL.canParse(location, url)) return false;
  const to = new URL(location, url);
  const bare = (path: string) => path.replace(/\/+$/, "");
  return to.origin === url.origin && to.pathname !== url.pathname && bare(to.pathname) === bare(url.pathname) && to.search === url.search;
}

const LOGIN_PATH = /log-?in|sign-?in|auth|sso/i;
const SESSION_COOKIE = /sess|sid$|^sid|auth|token|jwt|login|remember/i;
const CSRF_NAME = /csrf|xsrf/i;
/** Headers and query parameters that may say who sends a request. */
const CREDENTIAL_HEADER = /^authorization$|(^|[-_])(api[-_]?key|key|token|secret|session([-_]?id)?)$/i;
const CREDENTIAL_QUERY = /^(x[-_])?(api[-_]?key|access[-_]?(key|token)|auth[-_]?(key|token)|session[-_]?id)$/i;
const NO_CREDENTIAL = /csrf|xsrf|idempot|^sec-/i;

interface Item {
  index: number;
  raw: HarEntry;
  /** Which operation of a GraphQL batch this is. `raw` is then the request and the answer for that operation alone. */
  part?: number;
  url: URL;
  exchange: Exchange;
  /** The request opened a WebSocket that carried messages, and `url` has http or https in place of ws or wss. */
  socket: boolean;
  /** The request that opened a WebSocket, or was to open one, counts by itself. */
  handshake: boolean;
  /** Hashes of the session values the request carried. */
  sessionHashes: string[];
  /** Hashes of the session values the response issued. */
  issuedHashes: string[];
  /** Auth Schemes whose session identifiers the request carried. */
  schemes: Set<string>;
  actor: string;
  stateId?: string;
}

const PART = "#";
/** What `readings` and `placed` call an exchange: its hash, and the number of the operation when it is a batch. */
const keyOf = ({ exchange, part }: Pick<Item, "exchange" | "part">) => (part === undefined ? exchange.hash : `${exchange.hash}${PART}${part}`);
/** The hash of the exchange that a key of `placed` is about. */
export const hashOfKey = (key: string): string => key.split(PART)[0]!;
/** An exchange under the keys that `placed` has for it: one, or one for each operation of a GraphQL batch. */
export const keysOf = (exchange: Exchange): Array<{ key: string; entry: HarEntry }> =>
  graphqlBatch(exchange.entry)?.map((entry, part) => ({ key: keyOf({ exchange, part }), entry })) ?? [{ key: exchange.hash, entry: exchange.entry }];

function responseText(entry: HarEntry): string | undefined {
  const content = entry.response?.content;
  if (content?.text === undefined) return undefined;
  return content.encoding === "base64" ? Buffer.from(content.text, "base64").toString("utf8") : content.text;
}

function jsonOf(text: string | undefined): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const responseMime = (entry: HarEntry) => normalizeContentType(entry.response?.content?.mimeType || headerValue(entry.response?.headers, "content-type"));

function isStatic(entry: HarEntry, url: URL): boolean {
  return isStaticContentType(responseMime(entry)) || STATIC_PATH.test(url.pathname);
}

/** Request cookies, from HAR's cookies array or the Cookie header. */
function requestCookies(entry: HarEntry): HarHeader[] {
  if (entry.request.cookies?.length) return entry.request.cookies;
  return (headerValue(entry.request.headers, "cookie") ?? "")
    .split(";")
    .map((p) => p.trim())
    .filter((p) => p.includes("="))
    .map((p) => ({ name: p.slice(0, p.indexOf("=")).trim(), value: p.slice(p.indexOf("=") + 1).trim() }));
}

interface IssuedCookie extends HarHeader {
  httpOnly?: boolean;
  expires?: string;
}

/** Cookies a response sets with a value; cleared and already expired cookies are left out. */
function responseCookies(entry: HarEntry): IssuedCookie[] {
  const response = entry.response;
  if (!response) return [];
  const list: IssuedCookie[] = response.cookies?.length
    ? (response.cookies as IssuedCookie[])
    : response.headers
        .filter((h) => h.name.toLowerCase() === "set-cookie")
        .map((h) => {
          const [pair = "", ...attrs] = h.value.split(";").map((s) => s.trim());
          const ended = attrs.some((a) => /^max-age=(0|-\d+)$/i.test(a));
          const expires = ended ? new Date(0).toISOString() : attrs.find((a) => /^expires=/i.test(a))?.slice(8);
          const eq = pair.indexOf("=");
          return {
            name: pair.slice(0, Math.max(eq, 0)).trim(), // no "=": a cookie without a name
            value: pair.slice(eq + 1).trim(),
            httpOnly: attrs.some((a) => a.toLowerCase() === "httponly"),
            ...(expires && !Number.isNaN(Date.parse(expires)) ? { expires: new Date(expires).toISOString() } : {}),
          };
        });
  const now = entry.startedDateTime ? Date.parse(entry.startedDateTime) : Date.now();
  return list.filter((c) => c.value && c.value !== '""' && !(c.expires && Date.parse(c.expires) < now));
}

function bodyFields(entry: HarEntry): Record<string, unknown> | undefined {
  const text = entry.request.postData?.text;
  if (!text) return undefined;
  const type = entry.request.postData?.mimeType || headerValue(entry.request.headers, "content-type") || "";
  if (/json/i.test(type)) {
    const v = jsonOf(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  }
  if (/x-www-form-urlencoded/i.test(type)) return Object.fromEntries(new URLSearchParams(text));
  return undefined;
}

/** The user name a request signs in with: a user field and a password field that it sends, or HTTP Basic credentials. */
function loginUser(entry: HarEntry): string | undefined {
  const fields = sentFields(capturedRequest(entry), bodyFields(entry));
  if (Object.keys(fields).length) {
    const keys = Object.keys(fields);
    const user = keys.find((k) => USER_FIELD.test(k) && typeof fields[k] === "string" && fields[k]);
    if (user && keys.some((k) => PASSWORD_FIELD.test(k))) return String(fields[user]);
  }
  return basicUser(entry);
}

/** The user that a WS-Security header names, as an Auth Scheme says where it is. */
const WSS_USER = { location: "body" as const, name: "wsse:Username" };

/** The values of the elements of a SOAP header that have a name, which may leave out the prefix or begin with the elements around it. */
function soapHeaderValues(entry: HarEntry, name: string): string[] {
  const parts = readSoap(capturedRequest(entry))?.parts.filter((p) => p.in === "soap-header") ?? [];
  return parts.flatMap(({ elementPath: path, value }) => (typeof value === "string" && (path === name || path.endsWith(`/${name}`) || (!/[:/]/.test(name) && /[^/:]+$/.exec(path)?.[0] === name)) ? [value.trim()] : []));
}

function basicUser(entry: HarEntry): string | undefined {
  const auth = headerValue(entry.request.headers, "authorization");
  if (!auth || !/^basic\s+/i.test(auth)) return undefined;
  try {
    const decoded = Buffer.from(auth.replace(/^basic\s+/i, ""), "base64").toString("utf8");
    return decoded.includes(":") ? decoded.slice(0, decoded.indexOf(":")) || undefined : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a page asks again for what a sign-in sent as the password. */
function asksForPassword(entry: HarEntry, fields: Record<string, unknown>): boolean {
  if (!/html/i.test(responseMime(entry) ?? "")) return false;
  return (responseText(entry)?.match(/<input\b[^>]*>/gi) ?? []).some((tag) => {
    const name = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)?.slice(1).find((v) => v !== undefined);
    return /\btype\s*=\s*["']?password\b/i.test(tag) && name !== undefined && PASSWORD_FIELD.test(name) && name in fields;
  });
}

/**
 * Whether a sign-in was refused: its answer, or the page that it redirects to, asks for the password again, or that
 * redirect ends at a sign-in page. An address alone does not tell, since an application may have its form at `/` and go
 * back there when the sign-in worked.
 */
function wasRefused(items: Item[], at: number): boolean {
  const fields = bodyFields(items[at]!.raw) ?? {};
  let item = items[at]!;
  for (let i = at, hops = 0; hops < 5; hops++) {
    const status = item.raw.response?.status ?? 0;
    if (status < 300 || status >= 400) return asksForPassword(item.raw, fields);
    const location = headerValue(item.raw.response?.headers, "location");
    if (!location || !URL.canParse(location, item.url)) return false;
    const target = new URL(location, item.url);
    target.hash = "";
    const next = items.findIndex((x, k) => k > i && k <= i + 200 && x.raw.request.method.toUpperCase() === "GET" && x.url.href.split("#")[0] === target.href);
    const landed = next < 0 ? undefined : items[next]!;
    const onward = landed?.raw.response && landed.raw.response.status >= 300 && landed.raw.response.status < 400;
    if (!landed || !onward) return SIGN_IN_PAGE.test(target.pathname) || (!!landed && asksForPassword(landed.raw, fields));
    [item, i] = [landed, next];
  }
  return false;
}

/** Whether a request may have signed somebody in, in a way that shows no user name. */
const maySignIn = (item: Item): boolean =>
  (item.raw.request.method.toUpperCase() !== "GET" && OTHER_SIGN_IN.test(item.url.pathname)) || [...item.url.searchParams.keys()].some((k) => SIGN_IN_ANSWER.test(k));

type Identifier = NonNullable<AuthScheme["sessionIdentifiers"]>[number];

/** The session values a request carries for one identifier. */
export function carriedValues(entry: HarEntry, url: URL, id: Identifier): string[] {
  let values: string[] = [];
  if (id.location === "cookie") values = requestCookies(entry).filter((c) => c.name === id.name).map((c) => c.value);
  else if (id.location === "header") values = entry.request.headers.filter((h) => h.name.toLowerCase() === id.name.toLowerCase()).map((h) => h.value);
  else if (id.location === "query") values = url.searchParams.getAll(id.name);
  else if (id.location === "body") {
    const v = bodyFields(entry)?.[id.name];
    values = typeof v === "string" ? [v] : soapHeaderValues(entry, id.name);
  }
  return values
    .map((v) => {
      if (id.valuePrefix) {
        if (!v.toLowerCase().startsWith(id.valuePrefix.toLowerCase())) return "";
        v = v.slice(id.valuePrefix.length);
      }
      if (id.valuePattern) {
        try {
          const m = new RegExp(id.valuePattern).exec(v);
          v = m ? (m[1] ?? m[0]) : "";
        } catch {
          /* an invalid pattern is reported by the linter */
        }
      }
      return v.trim();
    })
    .filter(Boolean);
}

/** String values in a JSON response under token-like keys: candidates for bearer tokens issued by the response. */
function issuedTokens(entry: HarEntry): string[] {
  const out: string[] = [];
  const visit = (v: unknown, key: string, depth: number) => {
    if (depth > 4) return;
    if (typeof v === "string") {
      if (/token|jwt|session|bearer/i.test(key) && v.length >= 16) out.push(v);
    } else if (Array.isArray(v)) v.slice(0, 20).forEach((x) => visit(x, key, depth + 1));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) visit(x, k, depth + 1);
  };
  visit(jsonOf(responseText(entry)), "", 0);
  return out;
}

/** Session values a response issues for one identifier. */
function issuedValues(entry: HarEntry, id: Identifier): string[] {
  if (id.location === "cookie") return responseCookies(entry).filter((c) => c.name === id.name).map((c) => c.value);
  if (id.location === "header") return issuedTokens(entry);
  return [];
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const count = (record: Record<string, number>, key: string) => (record[key] = (record[key] ?? 0) + 1);

function provenance(source: string, sourceRef: string | undefined, evidence: string[], confidence: number): Provenance {
  return { origin: "observed", verified: false, confidence, source, ...(sourceRef ? { sourceRef } : {}), ...(evidence.length ? { evidence } : {}) };
}

/** Where a request belongs: its base URL (origin plus an API base path) and protocol. */
function placement(entry: HarEntry, url: URL): { baseUrl: string; protocol: Protocol } {
  const segments = url.pathname.split("/").filter(Boolean);
  let basePath = "";
  if (segments[0] && API_SEGMENT.test(segments[0]) && segments.length > 1) {
    basePath = `/${segments[0]}`;
    if (/^(api|rest)$/i.test(segments[0]) && segments[1] && /^v\d+(\.\d+)?$/i.test(segments[1]) && segments.length > 2) basePath += `/${segments[1]}`;
  }
  const baseUrl = `${url.origin}${basePath}`;
  if (basePath) return { baseUrl, protocol: "rest" };
  const method = entry.request.method.toUpperCase();
  const mime = responseMime(entry) ?? "";
  const requestType = normalizeContentType(headerValue(entry.request.headers, "content-type")) ?? "";
  const dataLike = /json|xml/.test(mime) || /json|xml/.test(requestType);
  return { baseUrl, protocol: (method === "GET" || method === "POST") && !dataLike ? "document" : "rest" };
}

/** Whether the server answered the request for a WebSocket with something else. */
const refusedSocket = (entry: HarEntry): boolean => (entry.response?.status ?? 0) >= 200;
/** Where a WebSocket is, whatever ids the path holds. */
const socketAddress = (url: URL): string => `${url.host} ${normalizePathTemplate(inferPathTemplate(url.pathname).template)}`;
/** What tells the request for a WebSocket from an ordinary GET at its address. */
const UPGRADE: Discriminator = { in: "header", nameOrPath: "Upgrade", value: "websocket" };
/** The request for a WebSocket as the GET that it is, without what a browser writes by itself and the query, which often holds a ticket. */
const asRequest = (raw: HarEntry, url: URL): HarEntry => ({
  ...raw,
  request: { ...raw.request, url: url.origin + url.pathname, queryString: [], headers: [...raw.request.headers.filter((h) => !/^(upgrade|sec-websocket-.*|pragma|cache-control)$/i.test(h.name)), { name: UPGRADE.nameOrPath, value: UPGRADE.value }] },
});

/** The path of a URL relative to a Target Scope's base URL. */
function relativePath(url: URL, baseUrl: string): string {
  const basePath = new URL(baseUrl).pathname.replace(/\/$/, "");
  const path = url.pathname;
  return basePath && path.startsWith(basePath) ? path.slice(basePath.length) || "/" : path || "/";
}

function scopeCovers(scope: TargetScope, url: string): boolean {
  if (!scope.baseUrl) return false;
  const base = scope.baseUrl.replace(/\/$/, "");
  return url === base || url.startsWith(`${base}/`) || url.startsWith(`${base}?`);
}

export async function planImport(existing: WasmsDocument[], entries: HarEntry[], options: PlanOptions): Promise<ImportPlan> {
  const source = `wasms import ${options.format}`;
  const sourceRef = options.sourceRef;
  const before = new Map(existing.map((d) => [d.id, canonicalJson(d)]));
  let graph = new Graph(existing.map((d) => structuredClone(d)));
  const created = new Set<string>();
  const add = <T extends WasmsDocument>(doc: T): T => {
    graph.add(doc);
    created.add(doc.id);
    return doc;
  };
  const report: ImportReport = {
    entries: entries.length,
    imported: 0,
    skipped: { static: 0, other: 0 },
    exchanges: 0,
    created: {},
    updated: {},
    deleted: {},
    observations: { created: 0, updated: 0, unchanged: 0 },
    byState: {},
    unattributed: 0,
    sessions: [],
    credentials: [],
    leftOut: 0,
    notes: [],
    mapping: { exchanges: 0, passed: 0, notChecked: 0, skipped: [], leftOut: [], problems: [] },
  };

  // ----- 1. select entries, in time order, and make exchanges -----
  const ordered = entries.map((raw, index) => ({ raw, index })).sort((a, b) => (Date.parse(a.raw.startedDateTime ?? "") || 0) - (Date.parse(b.raw.startedDateTime ?? "") || 0) || a.index - b.index);
  let items: Item[] = [];
  const readings = new Map<string, Reading>();
  const places = new Map<string, Reading>();
  const names = options.states ?? options.stored?.map((e) => e.state);
  const emptySockets = new Set<string>();
  // Addresses at which a server refused a WebSocket to somebody. Who got one there is of interest too.
  const refusals = new Set(entries.filter((e) => isSocket(e) && refusedSocket(e) && URL.canParse(e.request.url)).map((e) => socketAddress(new URL(e.request.url))));
  const refusedAt = (url: URL) => {
    if (refusals.has(socketAddress(url))) return true;
    const at = addressOf(graph, url.href);
    return !!at && graph.interfacesOn(at.scope.id).filter((i) => i.protocol === "rest").flatMap((i) => graph.interactionsOf(i.id)).some((i) => {
      const rep = i.representation as { path?: string; discriminator?: Discriminator };
      return canonicalJson(rep.discriminator ?? null) === canonicalJson(UPGRADE) && !!rep.path && !!matchPathTemplate(rep.path, at.path);
    });
  };
  const slashRedirects = new Set<string>();
  for (const { raw, index } of ordered) {
    let url: URL;
    let socket = isSocket(raw);
    let handshake = false;
    try {
      url = new URL(socket ? raw.request.url.replace(/^ws/i, "http") : raw.request.url);
    } catch {
      report.skipped.other++;
      continue;
    }
    if (!/^https?:$/.test(url.protocol) || raw.request.method.toUpperCase() === "CONNECT") {
      report.skipped.other++;
      continue;
    }
    if (socket) {
      // The request that opens a WebSocket is a GET. It counts by itself where somebody was refused.
      handshake = refusedSocket(raw) || (raw.response?.status === 101 && refusedAt(url));
      socket = raw.response?.status === 101 && hasMessages(raw);
      if (!socket && !handshake) {
        emptySockets.add(url.pathname);
        report.skipped.other++;
        continue;
      }
    } else if (!options.keepStatic && !options.stored && isStatic(raw, url)) {
      report.skipped.static++;
      continue;
    }
    // A server that sends `/page` on to `/page/` says nothing about the page, and both are one Interaction. Kept as an
    // Observation, it would stand beside the real answer as a second result for the same request.
    if (!socket && !handshake && !options.stored && onlyAddsSlash(raw, url)) {
      slashRedirects.add(url.pathname);
      report.skipped.other++;
      continue;
    }
    const state = names?.[index]?.trim();
    const exchange = options.stored?.[index] ?? (await toExchange(isSocket(raw) ? boundMessages(raw) : raw, { source, ...(state && { state }) }));
    // Browsers and tools write a request that got no answer with the status 0 or -1. The evidence keeps it.
    const { response, ...unanswered } = raw;
    items.push({ index, raw: response && response.status < 100 ? unanswered : raw, url, socket, handshake, exchange, sessionHashes: [], issuedHashes: [], schemes: new Set(), actor: ANONYMOUS });
  }
  report.imported = items.length;
  if (slashRedirects.size) report.notes.push(`Skipped ${slashRedirects.size === 1 ? "the redirect" : `${slashRedirects.size} redirects`} that only ${[...slashRedirects].some((p) => p.endsWith("/")) ? "add or remove" : "add"} a slash at the end, such as ${[...slashRedirects].slice(0, 3).join(", ")}.`);
  if (emptySockets.size) report.notes.push(`Skipped the WebSocket at ${[...emptySockets].slice(0, 5).join(", ")}: the capture has no messages of it.`);
  const exchanges = new Map(items.map((i) => [i.exchange.hash, i.exchange]));
  report.exchanges = exchanges.size;
  if (!items.length) return { documents: [], deleted: [], exchanges: [], readings, placed: places, report };
  const first = items[0]!;
  const setAside = new Set<string>(); // exchanges that are not modelled, by decision
  const isSetAside = (scope: TargetScope | undefined, method: string, path: string) => {
    const { skip, noFit } = scopeDecisions(scope);
    return [...skip, ...noFit].some((d) => matchesPattern(d, method, path));
  };
  for (const { exchange, raw, url } of items) {
    const at = addressOf(graph, isSocket(raw) ? url.href : raw.request.url);
    if (at && isSetAside(at.scope, raw.request.method, at.path)) setAside.add(exchange.hash);
  }
  items = items.filter((i) => !setAside.has(i.exchange.hash));
  report.leftOut = report.imported - items.length;
  report.imported = items.length;

  // ----- 2. the Application -----
  let app = graph.application;
  if (!app) {
    const host = first.url.host;
    app = add<Application>({
      $schema: schemaUrl("core/application.json"),
      id: newId("application"),
      // The slug the tester chose names it better than a host such as 127.0.0.1:8081; the description keeps the origin.
      name: options.name ?? options.slug ?? host,
      ...(options.slug && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(options.slug) ? { slug: options.slug } : {}),
      description: `Modelled from traffic to ${first.url.origin} imported with ${source}.`,
      provenance: provenance(source, sourceRef, [first.exchange.hash], 0.9),
    });
  }
  const appId = app.id;

  // ----- 3. Auth Schemes: the model's, or ones inferred from the traffic -----
  // WS-Security names the user in a place of its own, so a scheme need not say where.
  let schemes = graph.authSchemes.map((s) => (s.type === "ws-security" && !s.sessionIdentifiers?.length ? { ...s, sessionIdentifiers: [WSS_USER] } : s)).filter((s) => s.sessionIdentifiers?.length);
  if (!schemes.length) schemes = inferAuthSchemes(items, appId, source, sourceRef, report).map((s) => add(s));
  else {
    // A first capture may hold no write. What a later one shows is added to a scheme that the importer made and nobody has reviewed.
    for (const s of schemes) {
      if (s.type !== "session-cookie" || s.companionTokens?.length || s.provenance?.verified || !s.provenance?.source?.startsWith("wasms import")) continue;
      const tokens = inferCompanionTokens(items);
      if (tokens.length) s.companionTokens = tokens;
    }
  }
  const signed = graph.authSchemes.some((s) => s.type === "ws-security") ? undefined : items.find((i) => soapHeaderValues(i.raw, WSS_USER.name).length);
  if (signed) {
    schemes.push(
      add<AuthScheme>({
        $schema: schemaUrl("core/auth-scheme.json"),
        id: newId("authScheme"),
        applicationRef: appId,
        name: "WS-Security UsernameToken",
        description: "Inferred from imported traffic: the SOAP header names the user of each request.",
        type: "ws-security",
        sessionIdentifiers: [WSS_USER],
        provenance: provenance(source, sourceRef, [signed.exchange.hash], 0.6),
      }),
    );
    report.notes.push('Inferred Auth Scheme "WS-Security UsernameToken" (ws-security); review it.');
  } else if (!schemes.length) report.notes.push("No session cookie or Authorization header found: every request is attributed to Anonymous.");

  // ----- 4. attribute each request to an actor through the session values it carries -----
  const accountless = graph.states.filter((s) => !s.principalRef && (ANONYMOUS_NAME.test(s.name) || !(s.extensions?.[EXTENSION] as StateExtension | undefined)?.sessionHashes?.length));
  const anonymousState = accountless.find((s) => s.name.toLowerCase() === "anonymous") ?? accountless.find((s) => ANONYMOUS_NAME.test(s.name)) ?? accountless.find((s) => ANONYMOUS_WORD.test(s.name));
  /** Whether a name given for the recording means nobody. A State of that name in the model decides, before the words do. */
  const meansNobody = (name: string) => {
    const state = graph.states.find((s) => s.name.toLowerCase() === name.toLowerCase());
    return state ? state === anonymousState : ANONYMOUS_NAME.test(name);
  };
  const known = new Map<string, string>(); // session value hash -> actor
  for (const state of graph.states) for (const h of ((state.extensions?.[EXTENSION] as StateExtension | undefined)?.sessionHashes ?? [])) known.set(h, `state:${state.id}`);
  // Only signed-in actors own session values. One given to a request without a session may be signed in
  // later in a way the importer does not recognise (single sign-on, say), so it does not mark Anonymous.
  const remember = (actor: string, hash: string, overwrite: boolean) => {
    if (actor === UNATTRIBUTED || actor === ANONYMOUS) return;
    if (overwrite || !known.has(hash)) known.set(hash, actor);
  };
  const givenBeforeSignIn = new Set<string>(); // hashes of session values issued to requests that nobody was signed in for
  const loginEvidence = new Map<string, string>(); // actor -> exchange hash of a sign-in
  const signedInAs = new Map<string, string>(); // named actor -> user name
  // Named actors whose session is known, from this capture or an earlier one.
  const signedIn = new Set<string>();
  // Named actors that signed out and have not signed in again, and the session values that were given out since.
  const signedOut = new Set<string>();
  const visitorSessions = new Set<string>();
  // Named actors without a State whose session belongs to one that an earlier import called after its user, and its values.
  const calledAfterUser = new Map<string, { state: State; hashes: Set<string> }>();
  // Named actors that signed in as someone other than the user of the State, and the actor that acts since.
  const signedInAsOther = new Map<string, string>();
  // For the report: named actors with the sign-ins that do not count, and with the other users whose sessions they carried.
  const doubtfulSignIns = new Map<string, Set<string>>();
  const othersSessions = new Map<string, Set<string>>();
  const note = (map: Map<string, Set<string>>, actor: string, user: string) => void (map.get(actor) ?? map.set(actor, new Set()).get(actor)!).add(user);
  const stateNamed = (actor: string) => graph.states.find((s) => s.name.toLowerCase() === actor.slice(NAMED.length).toLowerCase());
  const stateOf = (actor: string | undefined) => (actor?.startsWith("state:") ? (graph.get(actor.slice(6)) as State | undefined) : undefined);
  const knownPrincipal = (user: string) => graph.principals.find((p) => p.username?.toLowerCase() === user.toLowerCase() || p.name.toLowerCase() === user.toLowerCase());
  // A user is a Principal of the model, or a name that it does not know yet.
  const userId = (user: string) => knownPrincipal(user)?.id ?? `user:${user.toLowerCase()}`;
  const userName = (id: string) => (id.startsWith("user:") ? id.slice(5) : (graph.get(id) as Principal | undefined)?.name ?? id);
  /** The user of a named actor: that of its State, or else the one that signed in here, or else the one whose session it has. */
  const ownUser = (actor: string): string | undefined => {
    const state = stateNamed(actor);
    if (state?.principalRef) return state.principalRef;
    if (signedInAs.has(actor)) return userId(signedInAs.get(actor)!);
    return state ? undefined : calledAfterUser.get(actor)?.state.principalRef;
  };
  const userOfActor = (actor: string) => (actor.startsWith("principal:") ? userId(actor.slice(10)) : stateOf(actor)?.principalRef);
  for (const [at, item] of items.entries()) {
    const carried: string[] = [];
    for (const scheme of schemes) {
      for (const id of scheme.sessionIdentifiers ?? []) {
        const values = carriedValues(item.raw, item.url, id);
        if (values.length) item.schemes.add(scheme.id);
        carried.push(...values);
      }
    }
    item.sessionHashes = await Promise.all([...new Set(carried)].map((v) => hashText(v)));
    const name = names?.[item.index]?.trim();
    const actorNamed = name && !meansNobody(name) ? `${NAMED}${name}` : undefined;
    if (actorNamed) {
      // The session says whose request it is. Without a known one it is that of the user who signed in last, if any still is.
      const sessions = item.sessionHashes.map((h) => known.get(h)).filter((a) => a !== undefined);
      if (!stateNamed(actorNamed) && !signedInAs.has(actorNamed)) {
        const state = sessions.map(stateOf).find((s) => s?.principalRef && (graph.get(s.principalRef) as Principal | undefined)?.name === s.name);
        if (state && !calledAfterUser.has(actorNamed)) calledAfterUser.set(actorNamed, { state, hashes: new Set() });
        const called = calledAfterUser.get(actorNamed);
        if (called) for (const h of item.sessionHashes) if (stateOf(known.get(h)) === called.state) called.hashes.add(h);
      }
      const own = ownUser(actorNamed);
      const others = own && sessions.find((a) => userOfActor(a) && userOfActor(a) !== own);
      if (others) {
        item.actor = others;
        if (stateOf(others)) note(othersSessions, actorNamed, userName(userOfActor(others)!));
      } else if (sessions.some((a) => a === actorNamed || (own && userOfActor(a)))) item.actor = actorNamed;
      else if (item.sessionHashes.length ? item.sessionHashes.every((h) => visitorSessions.has(h)) : signedOut.has(actorNamed)) item.actor = ANONYMOUS;
      else item.actor = signedInAsOther.get(actorNamed) ?? actorNamed;
      if (item.actor === actorNamed && sessions.some((a) => stateOf(a)?.principalRef)) signedIn.add(actorNamed);
      for (const h of item.sessionHashes) remember(item.actor, h, true);
    } else if (!item.sessionHashes.length) item.actor = ANONYMOUS;
    else if (name) {
      // The recording says that nobody was signed in. Only a sign-in that was seen says otherwise.
      item.actor = item.sessionHashes.map((h) => known.get(h)).find(Boolean) ?? ANONYMOUS;
    } else {
      // A user that the request names itself comes before its cookie, which a client may have got for another user.
      const signer = soapHeaderValues(item.raw, WSS_USER.name)[0];
      if (signer) {
        const principal = knownPrincipal(signer)?.id;
        const own = principal && graph.states.find((s) => s.principalRef === principal && s.authSchemeRef && item.schemes.has(s.authSchemeRef));
        item.actor = known.get(await hashText(signer)) ?? (own ? `state:${own.id}` : `principal:${signer}`);
      } else {
        const basic = basicUser(item.raw);
        item.actor = item.sessionHashes.map((h) => known.get(h)).find(Boolean) ?? (basic ? `principal:${basic}` : UNATTRIBUTED);
      }
      for (const h of item.sessionHashes) remember(item.actor, h, false);
    }
    const status = item.raw.response?.status ?? 0;
    if (!status) continue;
    // A server may rotate the session on any response, a refused one included.
    const identifiers = schemes.flatMap((s) => s.sessionIdentifiers ?? []);
    const issued = new Set(identifiers.flatMap((id) => issuedValues(item.raw, id)));
    item.issuedHashes = await Promise.all([...issued].map((v) => hashText(v)));
    const fresh = item.issuedHashes.filter((h) => !item.sessionHashes.includes(h));
    const redirects = status >= 300 && status < 400;
    const user = status < 400 && (issued.size || redirects) ? loginUser(item.raw) : undefined;
    const refused = user !== undefined && wasRefused(items, at);
    if (user !== undefined && !refused) {
      // A successful sign-in: the session values it issues, or (without new ones) the ones it carried, are the user's.
      let actor = `principal:${user}`;
      if (actorNamed) {
        // A session of someone else that a new State began with is not its own when the State signs in as another user.
        const called = calledAfterUser.get(actorNamed);
        if (called && !signedInAs.has(actorNamed) && called.state.principalRef !== userId(user)) {
          const theirs = `state:${called.state.id}`;
          for (const earlier of items.slice(0, at + 1)) if (earlier.actor === actorNamed && earlier.sessionHashes.some((h) => called.hashes.has(h))) earlier.actor = theirs;
          for (const h of called.hashes) if (known.get(h) === actorNamed) known.set(h, theirs);
          note(othersSessions, actorNamed, userName(called.state.principalRef!));
          calledAfterUser.delete(actorNamed);
          signedIn.delete(actorNamed);
        }
        // The State signs in here for the first time. What it sent before without a session, or with one that was given out
        // before anyone signed in, was sent by nobody. A session from before the recording may be signed in already: it stays.
        if (!signedIn.has(actorNamed)) {
          for (const earlier of items.slice(0, at + 1)) {
            if (earlier.actor !== actorNamed || !earlier.sessionHashes.every((h) => givenBeforeSignIn.has(h))) continue;
            earlier.actor = ANONYMOUS;
            for (const h of [...earlier.sessionHashes, ...earlier.issuedHashes]) if (known.get(h) === actorNamed) known.delete(h);
          }
        }
        signedIn.add(actorNamed);
        signedOut.delete(actorNamed);
        // The State may be another user's. What follows is then not that user's, unless the name is new: it may be another
        // name of the same user.
        const own = ownUser(actorNamed);
        if (own && userId(user) !== own && knownPrincipal(user)) {
          if (signedInAsOther.get(actorNamed) !== actor) report.notes.push(`The recording of "${actorNamed.slice(NAMED.length)}" signs in as ${user}, but the State is that of ${userName(own)}. The requests after that sign-in are attributed to ${user}.`);
          signedInAsOther.set(actorNamed, actor);
        } else {
          if (own && userId(user) !== own) note(doubtfulSignIns, actorNamed, user);
          else signedInAs.set(actorNamed, user);
          signedInAsOther.delete(actorNamed);
          actor = actorNamed;
        }
      } else {
        // This sign-in shows that the session it was sent with was not signed in until now.
        const before = item.sessionHashes.filter((h) => givenBeforeSignIn.has(h));
        for (const earlier of items.slice(0, at + 1)) if (earlier.actor === UNATTRIBUTED && earlier.sessionHashes.some((h) => before.includes(h))) earlier.actor = ANONYMOUS;
      }
      loginEvidence.set(actor, loginEvidence.get(actor) ?? item.exchange.hash);
      for (const h of issued.size ? item.issuedHashes : item.sessionHashes) {
        givenBeforeSignIn.delete(h);
        visitorSessions.delete(h);
        remember(actor, h, true);
      }
      continue;
    }
    if (refused) {
      if (actorNamed && ownUser(actorNamed) && ownUser(actorNamed) !== userId(user!)) note(doubtfulSignIns, actorNamed, user!);
      // Who still has to sign in was not signed in before.
      const before = item.sessionHashes.filter((h) => givenBeforeSignIn.has(h));
      for (const earlier of items.slice(0, at + 1)) if (earlier.actor === UNATTRIBUTED && earlier.sessionHashes.some((h) => before.includes(h))) earlier.actor = ANONYMOUS;
    }
    // A sign-out ends the session or replaces it. Its address alone does not tell: it may be that of a page that asks first.
    const ends = !issued.size && identifiers.some((id) => id.location === "cookie" && (item.raw.response?.headers ?? []).some((h) => h.name.toLowerCase() === "set-cookie" && h.value.trimStart().startsWith(`${id.name}=`)));
    if (status < 400 && LOGOUT_PATH.test(item.url.pathname) && (ends || (fresh.length && (redirects || item.raw.request.method.toUpperCase() !== "GET")))) {
      for (const h of fresh) {
        givenBeforeSignIn.add(h);
        if (actorNamed) visitorSessions.add(h);
      }
      if (actorNamed && (item.actor === ANONYMOUS || item.actor === (signedInAsOther.get(actorNamed) ?? actorNamed))) {
        signedInAsOther.delete(actorNamed);
        signedOut.add(actorNamed);
      }
      continue;
    }
    if (actorNamed && item.actor === ANONYMOUS && !refused && maySignIn(item)) {
      // From here on the name of the recording counts again: nothing shows that this is still a visitor.
      signedOut.delete(actorNamed);
      for (const h of item.sessionHashes) visitorSessions.delete(h);
    } else if (actorNamed && item.actor === ANONYMOUS) for (const h of fresh) visitorSessions.add(h);
    const nobody = item.actor === ANONYMOUS || (actorNamed && item.sessionHashes.every((h) => givenBeforeSignIn.has(h)));
    for (const h of item.issuedHashes) remember(item.actor, h, !!actorNamed);
    if (nobody) for (const h of fresh) givenBeforeSignIn.add(h);
    const called = actorNamed && calledAfterUser.get(actorNamed);
    if (called && item.sessionHashes.some((h) => called.hashes.has(h))) for (const h of fresh) called.hashes.add(h);
  }

  const some = (names: Set<string>) => [...names].slice(0, 3).join(", ") + (names.size > 3 ? ` and ${names.size - 3} more` : "");
  for (const [actor, users] of othersSessions) report.notes.push(`The recording of "${actor.slice(NAMED.length)}" holds requests with a session of ${some(users)}. They are attributed to that user.`);
  for (const [actor, users] of doubtfulSignIns)
    report.notes.push(`The recording of "${actor.slice(NAMED.length)}" signs in as ${some(users)}: refused, or a name that the model does not know. The requests after that stay with the State. If someone else did sign in, record that user as a State of its own.`);

  // ----- 5. States, and Principals for users seen signing in -----
  const states = new Map<string, State>();
  const defaultScheme = schemes[0];
  const principalFor = (user: string, evidence: string | undefined): Principal =>
    knownPrincipal(user) ??
    add<Principal>({
      $schema: schemaUrl("core/principal.json"),
      id: newId("principal"),
      applicationRef: appId,
      name: user,
      username: user,
      description: `Test account ${user}, seen signing in in imported traffic.`,
      provenance: provenance(source, sourceRef, evidence ? [evidence] : [], 0.9),
    });
  const stateFor = (actor: string): State => {
    const cached = states.get(actor);
    if (cached) return cached;
    let state: State | undefined;
    if (actor.startsWith("state:")) state = graph.get(actor.slice(6)) as State | undefined;
    else if (actor === ANONYMOUS) {
      state =
        anonymousState ??
        add<State>({
          $schema: schemaUrl("core/state.json"),
          id: newId("state"),
          applicationRef: appId,
          name: "Anonymous",
          description: "No session: requests that carried no session identifier.",
          provenance: provenance(source, sourceRef, [first.exchange.hash], 0.9),
        });
    } else if (actor === UNATTRIBUTED) {
      state =
        graph.states.find((s) => s.name === "Unattributed") ??
        add<State>({
          $schema: schemaUrl("core/state.json"),
          id: newId("state"),
          applicationRef: appId,
          name: "Unattributed",
          description: "Imported requests whose session the importer could not match to a known State. Move their Observations to the right State.",
          provenance: provenance(source, sourceRef, [], 0.5),
        });
    } else if (actor.startsWith(NAMED)) {
      const name = actor.slice(NAMED.length);
      const user = signedInAs.get(actor);
      const evidence = loginEvidence.get(actor);
      const principal = user === undefined ? undefined : principalFor(user, evidence);
      state =
        stateNamed(actor) ??
        // An earlier import without names called the State after its user.
        (principal && graph.states.find((s) => s.principalRef === principal.id && s.name === principal.name)) ??
        calledAfterUser.get(actor)?.state ??
        add<State>({
          $schema: schemaUrl("core/state.json"),
          id: newId("state"),
          applicationRef: appId,
          name,
          description: user === undefined ? `Requests that were recorded as ${name}.` : `Signed in as ${user}.`,
          ...(defaultScheme ? { authSchemeRef: defaultScheme.id } : {}),
          provenance: provenance(source, sourceRef, [evidence ?? items.find((i) => i.actor === actor)?.exchange.hash ?? first.exchange.hash], 0.9),
        });
      if (principal && !state.principalRef) {
        state.principalRef = principal.id;
        if (principal.roleRefs?.length && !state.roleRefs) state.roleRefs = principal.roleRefs;
      }
    } else {
      const user = actor.slice("principal:".length);
      const evidence = loginEvidence.get(actor);
      const principal = principalFor(user, evidence);
      const scheme = [...(items.find((i) => i.actor === actor && i.schemes.size)?.schemes ?? [])][0] ?? defaultScheme?.id;
      state =
        graph.states.find((s) => s.principalRef === principal.id) ??
        add<State>({
          $schema: schemaUrl("core/state.json"),
          id: newId("state"),
          applicationRef: appId,
          name: principal.name,
          description: `Signed in as ${user}.`,
          principalRef: principal.id,
          ...(principal.roleRefs?.length ? { roleRefs: principal.roleRefs } : {}),
          ...(scheme ? { authSchemeRef: scheme } : {}),
          provenance: provenance(source, sourceRef, evidence ? [evidence] : [], 0.9),
        });
    }
    if (!state) throw new Error(`no State for ${actor}`);
    states.set(actor, state);
    return state;
  };
  for (const item of items) {
    const state = stateFor(item.actor);
    item.stateId = state.id;
    count(report.byState, state.name);
    if (item.actor !== UNATTRIBUTED) continue;
    report.unattributed++;
    const session = sessionLabel(item.sessionHashes[0]!);
    const have = report.sessions.find((s) => s.session === session);
    if (have) have.requests++;
    else {
      const by = schemes.flatMap((s) => s.sessionIdentifiers ?? []).filter((id) => carriedValues(item.raw, item.url, id).length);
      report.sessions.push({ session, carriedBy: by.map((id) => `${id.location} ${id.name}`).join(", "), requests: 1, exchange: item.exchange.hash });
    }
  }
  report.credentials = credentialsOf(items.filter((i) => i.actor === ANONYMOUS), schemes);
  // Keep the hashes of attributed session values on each State, so a later import of traffic without the sign-in still attributes it.
  // Each hash is kept on one State: a session another user signed in with leaves the State that had it.
  const owned = new Map<string, string[]>();
  for (const [hash, actor] of known) {
    const id = stateFor(actor).id;
    (owned.get(id) ?? owned.set(id, []).get(id)!).push(hash);
  }
  for (const state of graph.states) {
    const { sessionHashes: had = [], ...ext } = (state.extensions?.[EXTENSION] as StateExtension | undefined) ?? {};
    const now = (owned.get(state.id) ?? []).sort();
    if (now.join() === had.join()) continue;
    const { [EXTENSION]: _, ...others } = state.extensions ?? {};
    const mine = { ...ext, ...(now.length ? { sessionHashes: now } : {}) };
    const extensions = { ...others, ...(Object.keys(mine).length ? { [EXTENSION]: mine } : {}) };
    if (Object.keys(extensions).length) state.extensions = extensions;
    else delete state.extensions;
  }

  // ----- 6. Target Scopes and Interfaces -----
  const ignoreHeaders = new Set<string>();
  for (const s of schemes) {
    for (const id of s.sessionIdentifiers ?? []) if (id.location === "header") ignoreHeaders.add(id.name.toLowerCase());
    for (const t of s.companionTokens ?? []) for (const p of [t.sendAs, ...(t.alsoAcceptedAs ?? [])]) if (p.location === "header") ignoreHeaders.add(p.name.toLowerCase());
  }
  /** The operations of a batch are placed one by one. Those that cannot be read are left to the mapping checks. */
  const partsOf = (item: Item): Item[] => (item.socket ? undefined : graphqlBatch(item.raw))?.map((raw, part) => ({ ...item, raw, part })).filter((i) => readGraphql(capturedRequest(i.raw))) ?? [item];
  const opening = (item: Item): Item[] => (item.handshake ? [...(item.socket ? [item] : []), { ...item, raw: asRequest(item.raw, item.url), socket: false }] : [item]);
  const placed = items.flatMap(partsOf).flatMap(opening).map((item) => ({ item, operation: undefined as Operation | undefined, ...placement(item.raw, item.url), ...(item.socket ? { protocol: "websocket" as Protocol } : item.handshake ? { protocol: "rest" as Protocol } : {}) }));
  const existingScopes = graph.targetScopes;
  for (const p of placed) {
    if (existingScopes.some((s) => scopeCovers(s, p.item.url.toString())) || graph.targetScopes.some((s) => s.baseUrl === p.baseUrl)) continue;
    const base = new URL(p.baseUrl);
    const ip = /^\d{1,3}(\.\d{1,3}){3}$/.test(base.hostname) || base.hostname.startsWith("[");
    add<TargetScope>({
      $schema: schemaUrl("core/target-scope.json"),
      id: newId("targetScope"),
      applicationRef: appId,
      name: `${base.host}${base.pathname === "/" ? "" : base.pathname}`,
      description: `Requests under ${p.baseUrl}, seen in imported traffic.`,
      urlRegex: `^${escapeRegex(p.baseUrl)}(?:[/?#]|$)`,
      baseUrl: p.baseUrl,
      ...(ip ? { ipAddress: base.hostname.replace(/^\[|\]$/g, "") } : { hostname: base.hostname }),
      ...(base.port ? { port: Number(base.port) } : {}),
      scheme: base.protocol === "https:" ? "https" : "http",
      tls: base.protocol === "https:",
      provenance: provenance(source, sourceRef, [p.item.exchange.hash], 0.9),
    });
  }
  const scopeOf = (url: string): TargetScope => graph.targetScopes.filter((s) => scopeCovers(s, url)).sort((a, b) => (b.baseUrl?.length ?? 0) - (a.baseUrl?.length ?? 0))[0]!;
  const interfaceFor = (scope: TargetScope, protocol: Protocol, evidence: string): Interface => {
    const found = graph.interfacesOn(scope.id).find((i) => i.protocol === protocol);
    if (found) return found;
    const where = scope.baseUrl ?? scope.name;
    const [name, description] = {
      document: [`Pages at ${scope.name}`, `Pages and navigations under ${where}, seen in imported traffic.`],
      graphql: [`GraphQL API at ${scope.name}`, `GraphQL operations under ${where}, seen in imported traffic.`],
      websocket: [`WebSocket at ${scope.name}`, `WebSocket messages under ${where}, seen in imported traffic.`],
      soap: [`SOAP service at ${scope.name}`, `SOAP operations under ${where}, seen in imported traffic.`],
    }[protocol as string] ?? [`HTTP API at ${scope.name}`, `HTTP requests under ${where} that are not page navigations, seen in imported traffic.`];
    return add<Interface>({
      $schema: schemaUrl("core/interface.json"),
      id: newId("interface"),
      applicationRef: appId,
      targetScopeRef: scope.id,
      name: name!,
      description: description!,
      protocol,
      provenance: provenance(source, sourceRef, [evidence], 0.8),
    });
  };

  const persisted = persistedOperations(placed.map((p) => capturedRequest(p.item.raw)));
  for (const p of placed) {
    if (p.item.socket) continue;
    const path = relativePath(p.item.url, scopeOf(p.item.url.toString()).baseUrl ?? p.item.url.origin);
    p.operation = await operationOf(capturedRequest(p.item.raw), path, { ignoreHeaders, persisted });
    if (p.operation) p.protocol = p.operation.protocol;
  }

  // ----- 7. words in paths that are values, such as the project in /projects/shop/issues -----
  const wordsOf = new Map<string, PathWords>(); // by Target Scope
  const decidedOn = (scope: TargetScope) => scopeDecisions(scope).templates;
  /** The path with the parameters that were decided for it. The words in the rest are looked for as in any path. */
  const opened = (scope: TargetScope, path: string) => {
    const names = decidedSegments(decidedOn(scope), path);
    return names.size ? path.split("/").map((s, i) => (names.has(i) ? `{${names.get(i)}}` : s)).join("/") : path;
  };
  const replaced = new Map<string, string>(); // Interactions that are now part of another
  const folded = new Map<string, string>(); // and Observations
  // What the answers call the id of a member is a value after /members. A path is that of one Target Scope, but pages and
  // the API that names their things are often on different ones, so the ids count for the whole Application.
  const ids: NamedThings["ids"] = new Map();
  const ownPaths = new Map<TargetScope, Set<string>>();
  for (const { item } of placed) {
    const status = item.raw.response?.status ?? 0;
    if (status < 200 || status >= 300 || !/json/.test(responseMime(item.raw) ?? "")) continue;
    const body = jsonOf(responseText(item.raw));
    if (body === undefined) continue;
    const scope = scopeOf(item.url.toString());
    const own = ownPaths.get(scope) ?? ownPaths.set(scope, new Set()).get(scope)!;
    collectIds(body, opened(scope, relativePath(item.url, scope.baseUrl ?? item.url.origin)), { ids, own });
  }
  for (const scope of graph.targetScopes) {
    const mine = placed.filter((p) => !p.operation && scopeOf(p.item.url.toString()) === scope);
    const decided = decidedOn(scope);
    if (!mine.length && !decided.length) continue;
    const models = graph.interfacesOn(scope.id).flatMap((i) => graph.interactionsOf(i.id)).filter((i) => i.protocol === "rest" || i.protocol === "document");
    const paths = [
      ...models.filter((i) => !i.observations?.length || i.observations.some((o) => o.response?.status && !refused(o.response.status))).map((i) => opened(scope, (i.representation as { path?: string }).path ?? "")),
      ...mine.filter((p) => p.item.raw.response?.status && !refused(p.item.raw.response.status)).map((p) => opened(scope, relativePath(p.item.url, scope.baseUrl ?? p.item.url.origin))),
    ];
    const extension = scope.extensions?.[EXTENSION] as ScopeExtension | undefined;
    // A decision can be about segments before the words of an earlier import, which are then words of all the paths that it joins.
    const known: PathWords = new Map();
    for (const [prefix, words] of Object.entries(extension?.pathWords ?? {})) {
      const at = opened(scope, prefix).replace(/\{[^{}]+\}/g, "{}");
      known.set(at, new Set([...(known.get(at) ?? []), ...words]));
    }
    const words = findPathWords(paths, known, { ids, own: ownPaths.get(scope) ?? new Set() });
    for (const [prefix, set] of known) if (!words.has(prefix)) words.set(prefix, set);
    // A value of a parameter that sounds like a secret stays out of the model, so it cannot tell Observations apart.
    for (const prefix of words.keys()) if (SECRET_INPUT.test(inferPathTemplate(`${prefix}/1`).parameters.at(-1)!.name)) words.delete(prefix);
    if (!words.size && !decided.length) continue;
    wordsOf.set(scope.id, words);
    if (words.size) scope.extensions = { ...scope.extensions, [EXTENSION]: { ...extension, pathWords: Object.fromEntries([...words].sort(([a], [b]) => (a < b ? -1 : 1)).map(([prefix, set]) => [prefix, [...set].sort()])) } };
    for (const [prefix, set] of words) {
      const fresh = [...set].filter((w) => !known.get(prefix)?.has(w)).sort();
      if (!fresh.length) continue;
      const shown = fresh.length > 5 ? `${fresh.slice(0, 5).join(", ")} and ${fresh.length - 5} more` : fresh.join(", ");
      report.notes.push(`In ${prefix}/{…}, read ${shown} as ${fresh.length === 1 ? "a value" : "values"} of one parameter, because they have the same pages below them or an answer has ${fresh.length === 1 ? "it as an id" : "them as ids"}.`);
    }
    const combined = combineInteractions(models, words, { decided, all: !!options.before });
    for (const [from, to] of combined.replaced) replaced.set(from, to);
    for (const [from, to] of combined.folded) folded.set(from, to);
    if (combined.replaced.size) report.notes.push(`Combined ${combined.replaced.size + new Set(combined.replaced.values()).size} Interactions into ${new Set(combined.replaced.values()).size}, because they differed only in a value in the path.`);
    if (combined.kept) report.notes.push(`Left ${combined.kept} ${combined.kept === 1 ? "Interaction" : "Interactions"} with such a value in the path as ${combined.kept === 1 ? "it is" : "they are"}, because somebody has worked on ${combined.kept === 1 ? "it" : "them"}.`);
  }
  if (replaced.size) graph = new Graph(graph.all().filter((d) => !replaced.has(d.id)).map((d) => withReplaced(d, replaced)));

  // ----- 8. Interactions and Observations -----
  interface Group {
    interaction: Interaction;
    stateId: string;
    disposition: Disposition;
    status: number;
    /** Words in the path that are values, by parameter. Each has Observations of its own: a State may read one project and not another. */
    words: Array<[string, string]>;
    known: PathWords;
    items: Array<{ item: Item; path: string }>;
    shape?: Shape;
    /** What decided the disposition, when the status alone does not. */
    when?: Criterion[];
  }
  const groups = new Map<string, Group>();
  const createdInteractions = new Set<string>();
  // Shapes may still grow in an Interaction of an earlier import that nobody has worked on, so that the order of the files does not matter.
  const growing = new Set(graph.interactions.filter(untouched).map((i) => i.id));
  const isOwn = (i: Interaction) => createdInteractions.has(i.id) || growing.has(i.id);
  // Interactions made by an import whose parameter Shapes so far come only from refused requests.
  const shapedByRefusals = new Set<string>(graph.interactions.filter((i) => growing.has(i.id) && i.observations?.length && i.observations.every((o) => (o.response?.status ?? 0) >= 400)).map((i) => i.id));
  const bodyBesideHeaders = new Set(items.filter((i) => i.raw.request.postData?.mimeType && !headerValue(i.raw.request.headers, "content-type")).map((i) => i.exchange.hash));
  const readingOf = (item: Item, interaction: Interaction, scope: TargetScope, disposition: Disposition): Reading => ({
    state: before.has(item.stateId!) ? item.stateId! : (graph.get(item.stateId!) as State).name!,
    interaction: before.has(interaction.id) ? interaction.id : `${scope.id} ${interactionSignature(interaction)}`,
    disposition,
  });
  /** One connection carries messages of several Interactions, so its hash alone is not enough. */
  const socketReading = (hash: string, interaction: Interaction, disposition: Disposition) => `${hash} ${interactionSignature(interaction)} ${disposition}`;
  const operations = new Map<string, string>(); // exchange hash -> the Interaction of the operation that its request calls
  for (const { item, baseUrl, protocol, ...recognised } of placed) {
    if (item.socket) continue;
    let operation = recognised.operation;
    const scope = scopeOf(item.url.toString()) ?? scopeOf(baseUrl);
    const iface = interfaceFor(scope, protocol, item.exchange.hash);
    for (const s of item.schemes) if (!(iface.authSchemeRefs ?? []).includes(s)) iface.authSchemeRefs = [...(iface.authSchemeRefs ?? []), s];
    const request = capturedRequest(item.raw);
    const path = relativePath(item.url, scope.baseUrl ?? item.url.origin);
    const words: PathWords = wordsOf.get(scope.id) ?? new Map();
    const status = item.raw.response?.status ?? 0;
    const names = decidedSegments(decidedOn(scope), path);
    const found = wordsIn(opened(scope, path), words);
    const scaffold = withNames(requestParameters(request, path, { ignoreHeaders, words: [...names.keys(), ...found.map(([i]) => i)] }), names);
    // Every item of a list counts, not only the first.
    const fields = bodyFields(item.raw) ?? {};
    for (const p of scaffold.parameters) if (p.in === "body" && fields[p.name] && typeof fields[p.name] === "object") p.shape = shapeOfValue(fields[p.name]);
    const navigationKind = request.method === "POST" ? "form-post" : "page";
    // A form that edits and one that deletes are both sent with POST to one address.
    // So are all calls of a JSON-RPC API.
    const chosen = decidedOperation(scopeDecisions(scope).operations, request, path);
    const override = item.handshake ? UPGRADE : chosen ?? methodOverride(request) ?? jsonRpcMethod(request);
    const representationFor = (template: string, discriminator = override) => ({
      method: request.method,
      path: template,
      ...(protocol === "document" ? { navigationKind } : {}),
      ...(scaffold.requestContentType ? { requestContentType: scaffold.requestContentType } : {}),
      ...(discriminator ? { discriminator } : {}),
    });
    // An Interaction fits when its template matches the path and its signature equals the request's under that template.
    const fits = (i: Interaction) => {
      const rep = i.representation as { path?: string; discriminator?: Discriminator };
      if (rep.path && !NOT_FOUND.has(status) && takesWordForId(i, rep.path, opened(scope, path), words, createdInteractions.has(i.id))) return false;
      // One that the model already has counts when the request carries it, also when it is no method override, such as grant_type.
      const own = !chosen && rep.discriminator && carriesDiscriminator(request, rep.discriminator) ? rep.discriminator : undefined;
      return !!rep.path && interactionSignature(i) === interactionSignature({ protocol: i.protocol, representation: representationFor(rep.path, own) as Interaction["representation"] });
    };
    // Imports used to leave the type out when only postData gave it. Such an Interaction is the same one, and gets its type below.
    // One that comes from a request without a body looks alike, so its evidence has to show a request of this capture that has one.
    const typeBesideHeaders = scaffold.requestContentType && bodyBesideHeaders.has(item.exchange.hash);
    const fitsWithType = (i: Interaction) => {
      const rep = i.representation as { requestContentType?: string };
      const evidence = [i.provenance, ...(i.observations ?? [])].flatMap((x) => (x?.evidence ?? []).map((e) => (typeof e === "string" ? e : e.ref)));
      return !rep.requestContentType && evidence.some((h) => bodyBesideHeaders.has(h)) && fits({ ...i, representation: { ...rep, requestContentType: scaffold.requestContentType } as Interaction["representation"] });
    };
    let interaction = operation ? findOperation(graph, iface, operation) : (findInteraction(graph, [iface], request.method, path, fits) ?? (typeBesideHeaders ? findInteraction(graph, [iface], request.method, path, (i) => before.has(i.id) && fitsWithType(i)) : undefined))?.interaction;
    if (operation) {
      // Clients choose their own prefixes. Read the request again with those that the Interaction has.
      const { namespaces } = (interaction?.representation ?? {}) as { namespaces?: Record<string, string> };
      if (operation.protocol === "soap" && namespaces) operation = (await operationOf(request, path, { ignoreHeaders, persisted, namespaces })) ?? operation;
      const accepted = (item.raw.response?.status ?? 0) < 400;
      if (interaction) mergeOperation(interaction, operation, { own: isOwn(interaction), fresh: createdInteractions.has(interaction.id), accepted, replace: accepted && shapedByRefusals.delete(interaction.id) });
      else {
        const { protocol, representation, name, safety } = operation;
        interaction = add<Interaction>({ $schema: schemaUrl("core/interaction.json"), id: newId("interaction"), interfaceRef: iface.id, name, protocol, representation, safety, provenance: provenance(source, sourceRef, [item.exchange.hash], 0.8) });
        createdInteractions.add(interaction.id);
        if (!accepted) shapedByRefusals.add(interaction.id);
      }
    } else if (!interaction) {
      const mime = responseMime(item.raw);
      const ok = (item.raw.response?.status ?? 0) < 300 && (item.raw.response?.status ?? 0) >= 200;
      interaction = add<Interaction>({
        $schema: schemaUrl("core/interaction.json"),
        id: newId("interaction"),
        interfaceRef: iface.id,
        name: `${item.handshake ? "Connect to" : request.method} ${(new URL(scope.baseUrl ?? item.url.origin).pathname.replace(/\/$/, "") + scaffold.template).replace(/(.)\/$/, "$1")}${override && !item.handshake ? ` (${override.nameOrPath.replace(/^\//, "")}=${override.value})` : ""}`,
        protocol,
        representation: {
          ...representationFor(scaffold.template),
          ...(scaffold.parameters.length ? { parameters: scaffold.parameters } : {}),
          ...(ok && mime ? { responseContentType: mime } : {}),
        } as Interaction["representation"],
        safety: safetyForMethod((!item.handshake && override?.value) || request.method),
        provenance: provenance(source, sourceRef, [item.exchange.hash], 0.8),
      });
      createdInteractions.add(interaction.id);
      if ((item.raw.response?.status ?? 0) >= 400) shapedByRefusals.add(interaction.id);
    } else {
      // Parameters this request adds (a query parameter seen only on the second page, say). Path parameters come with the template.
      // Shapes come from requests the server accepted: a refused request's values say little about the parameter.
      const rep = interaction.representation as { parameters?: HttpParameter[]; requestContentType?: string };
      if (scaffold.requestContentType) rep.requestContentType ??= scaffold.requestContentType;
      const params = rep.parameters ?? [];
      const accepted = (item.raw.response?.status ?? 0) < 400;
      const replace = accepted && shapedByRefusals.delete(interaction.id);
      let changed = false;
      for (const p of scaffold.parameters) {
        if (p.in === "path" && !replace) continue;
        const have = params.find((q) => q.in === p.in && q.name.toLowerCase() === p.name.toLowerCase());
        if (!have) {
          if (p.in === "path") continue;
          // The requests before this one lack it. Those that were refused may have been refused for that.
          params.push(isOwn(interaction) && !replace ? { ...p, presence: "optional" } : p);
          changed = true;
          continue;
        }
        if (p.repeatable) have.repeatable ??= true;
        if (isOwn(interaction) && have.shape && p.shape && accepted) have.shape = replace ? p.shape : mergeShapes(have.shape, p.shape);
      }
      if (isOwn(interaction) && accepted) {
        // A parameter that the server did without is optional.
        for (const q of params) if (q.in !== "path" && !scaffold.parameters.some((p) => p.in === q.in && p.name.toLowerCase() === q.name.toLowerCase())) q.presence ??= "optional";
      }
      if (changed) rep.parameters = params;
    }

    if (operation || chosen || jsonRpcMethod(request)) operations.set(item.exchange.hash, interaction.id);

    let { disposition, reason, when } = classifyResult(graph, interaction, item.raw);
    // Where the status alone would say something else, the signature of the Interface that said it is part of the result.
    if (!when && / default signature$/.test(reason) && dispositionForStatus(status) !== disposition) when = iface.defaultSignatures?.[disposition];
    const location = headerValue(item.raw.response?.headers, "location") ?? "";
    if (disposition === "redirected" && reason.startsWith("from status") && LOGIN_PATH.test(location)) disposition = "unauthenticated";
    const named = (interaction.representation as { path?: string }).path?.split("/") ?? [];
    const values = found.flatMap(([i, word]): Array<[string, string]> => (/^\{[^{}]+\}$/.test(named[i] ?? "") ? [[named[i]!.slice(1, -1), word]] : []));
    readings.set(keyOf(item), readingOf(item, interaction, scope, disposition));
    places.set(keyOf(item), { state: item.stateId!, interaction: interaction.id, disposition });
    const key = JSON.stringify([interaction.id, item.stateId, disposition, status, values]);
    const group = groups.get(key) ?? groups.set(key, { interaction, stateId: item.stateId!, disposition, status, words: values, known: words, items: [] }).get(key)!;
    group.items.push({ item, path });
    if (when) group.when = when;
    if (/json/.test(responseMime(item.raw) ?? "")) {
      const body = jsonOf(responseText(item.raw));
      if (body !== undefined) {
        const shape = shapeOfValue(body);
        group.shape = group.shape ? mergeShapes(group.shape, shape) : shape;
      }
    }
  }

  // One response Shape per Interaction and status, from every State's samples: an empty list in one
  // State's response then takes its item Shape from another's.
  const shapes = new Map<string, Shape>();
  for (const g of groups.values()) {
    if (!g.shape) continue;
    const key = `${g.interaction.id}|${g.status}`;
    const have = shapes.get(key);
    shapes.set(key, have ? mergeShapes(have, g.shape) : g.shape);
  }
  for (const g of groups.values()) if (g.shape) g.shape = shapes.get(`${g.interaction.id}|${g.status}`);

  /** The Observation of a group, as an import writes it. */
  const observe = (group: Group, id: string): Observation => {
    const { interaction, items: members } = group;
    const evidence = linksOf(group);
    const sample = members[0]!;
    const inputs: Input[] = readInputs(interaction, capturedRequest(sample.item.raw), sample.path)
      .filter((i) => !SECRET_INPUT.test(i.parameter ?? "") && !(typeof i.literal === "string" && /\beyJ[A-Za-z0-9_-]{8,}\./.test(i.literal)))
      .map((i) => ({ ...i, literal: withoutSecrets(i.literal as JsonValue, SECRET_INPUT) }));
    const raw = sample.item.raw;
    const mime = responseMime(raw);
    const location = headerValue(raw.response?.headers, "location");
    const state = graph.get(group.stateId) as State;
    const byOperation = interaction.protocol === "graphql" || interaction.protocol === "soap";
    const withheld = [...groups.values()].filter((g) => g.interaction === interaction && g.status === group.status && g.disposition === "partial").flatMap((g) => g.items.map((m) => m.item.raw));
    const criteria = [...(byOperation ? resultCriteria(interaction.protocol, members.map((m) => m.item.raw), topField(interaction), withheld) : []), ...(group.when ?? [])];
    const observation: Observation = {
      id,
      // GraphQL and SOAP can give several results under one status, and so can any result with a decided meaning.
      name: `${state.name}, ${group.status || "no response"}${(byOperation || group.when) && group.disposition !== "allowed" && group.status < 300 ? ` ${group.disposition}` : ""}`,
      stateRef: group.stateId,
      ...(inputs.length ? { inputs } : {}),
      ...(raw.response
        ? {
            response: {
              status: group.status,
              ...(mime ? { contentType: mime } : {}),
              ...(group.shape ? { body: { shape: group.shape } } : {}),
              ...(location && group.status >= 300 && group.status < 400 ? { redirectLocation: location } : {}),
              // An answer that a browser had in its cache can lack the header, and then has the type only beside the body.
              signature: [...new Map([...proposeResponseSignature(group.status, headerValue(raw.response.headers, "content-type") ? mime : undefined), ...criteria].map((c) => [canonicalJson(c), c])).values()],
            },
          }
        : {}),
      disposition: group.disposition,
      evidence,
      provenance: provenance(source, sourceRef, evidence.map((e) => e.ref), 0.9),
    };
    nameWords(observation, group.words.map(([, word]) => word));
    return observation;
  };
  const existingFor = (group: Group): Observation | undefined => {
    // One for a word is not the one for an id or for a name that the server does not know, and the other way round.
    const template = (group.interaction.representation as { path?: string }).path ?? "";
    return group.interaction.observations?.find((o) => o.stateRef === group.stateId && o.disposition === group.disposition && (o.response?.status ?? group.status) === group.status && canonicalJson(wordValues(o, template, group.known)) === canonicalJson(group.words));
  };

  const settled = options.before ? moveObservations(options.before) : new Map<Group, Observation>();
  /**
   * After a decision: Observations whose exchanges are now read otherwise go where these went, or go away when others
   * have them. Returns the Observations of the groups that a decision did not touch. Their State or disposition may
   * have been corrected since the import, and stays as it is.
   */
  function moveObservations(earlier: ReadonlyMap<string, Reading>): Map<Group, Observation> {
    const groupOf = new Map([...groups.values()].flatMap((g) => g.items.map(({ item }) => [keyOf(item), g] as const)));
    const keysFor = new Map<string, string[]>();
    for (const key of groupOf.keys()) (keysFor.get(hashOfKey(key)) ?? keysFor.set(hashOfKey(key), []).get(hashOfKey(key))!).push(key);
    /** What an Observation means by a link to an exchange: of a batch, the operation that its Interaction had. */
    const keyIn = (from: Interaction, o: Observation, hash: string): string => {
      const keys = keysFor.get(hash);
      if (!keys || keys[0] === hash) return hash;
      const mine = keys.filter((k) => was(k) === from.id);
      const result = (k: string) => earlier.get(k)!.disposition;
      // One whose result somebody corrected is the one that no other Observation has.
      const others = (from.observations ?? []).filter((x) => x !== o && x.evidence?.some((e) => e.ref === hash)).map((x) => x.disposition);
      return mine.find((k) => result(k) === o.disposition) ?? mine.find((k) => !others.includes(result(k))) ?? mine[0] ?? hash;
    };
    const was = (key: string) => {
      const at = earlier.get(key)?.interaction;
      return at && (replaced.get(at) ?? at);
    };
    const sameAsBefore = (key: string) => {
      const [before, is] = [earlier.get(key), readings.get(key)];
      return !!before && !!is && before.state === is.state && before.disposition === is.disposition && was(key) === is.interaction;
    };
    const kept = new Map<Group, Observation>();
    const leaving: Array<{ from: Interaction; o: Observation; hashes: string[] }> = [];
    for (const from of graph.interactions) {
      // The exchange that opened a WebSocket can be in a group too, but not because of its messages (moveSocketObservations).
      const grouped = (h: string) => from.protocol !== "websocket" && groupOf.has(h);
      for (const o of from.observations ?? []) {
        const refs = [...new Set((o.evidence ?? []).map((e) => keyIn(from, o, e.ref)))].filter((h) => grouped(h) || setAside.has(h));
        const go = refs.filter((h) => !sameAsBefore(h));
        for (const h of refs) if (!go.includes(h) && groupOf.get(h)!.interaction === from && !kept.has(groupOf.get(h)!)) kept.set(groupOf.get(h)!, o);
        if (!go.length) continue;
        if (go.length === refs.length) leaving.push({ from, o, hashes: go });
        else {
          const stays = groupOf.get(refs.find((h) => !go.includes(h))!)!;
          relink(o, stays, (e) => !refs.includes(keyIn(from, o, e.ref)) || (!!e.pinned && !go.includes(keyIn(from, o, e.ref))));
          report.observations.updated++;
        }
      }
    }
    for (const { from, o, hashes } of leaving) {
      const to = hashes.map((h) => groupOf.get(h)).filter((g) => g !== undefined);
      // Evidence that is not a stored exchange of a capture any more says nothing against the move.
      const unseen = (o.evidence ?? []).filter((e) => !hashes.includes(keyIn(from, o, e.ref)));
      const rep = from.representation as { path?: string };
      if (!to.length && unseen.length && !isSetAside(graph.get((graph.get(from.interfaceRef) as Interface).targetScopeRef) as TargetScope, effectiveMethod(from) ?? "", rep.path ?? "")) {
        // Only some requests of the Interaction were set aside. Nobody can tell whether the one behind this was.
        o.evidence = unseen;
        if (o.provenance?.evidence) o.provenance.evidence = [...new Set(unseen.map((e) => e.ref))];
        report.observations.updated++;
        continue;
      }
      from.observations = from.observations!.filter((x) => x !== o);
      const pinnedIn = (g: Group) => (o.evidence ?? []).filter((e) => e.pinned && groupOf.get(keyIn(from, o, e.ref)) === g);
      const free = to.find((g) => !kept.has(g) && !existingFor(g));
      if (free) {
        const next = observe(free, o.id);
        const state = graph.get(o.stateRef) as State | undefined;
        const { review } = o.provenance ?? {};
        const links = [...unseen, ...pinnedIn(free)];
        const moved: Observation = { ...o, ...next, ...(o.name && !o.name.startsWith(`${state?.name}, `) ? { name: o.name } : {}), evidence: [...links, ...next.evidence!.filter((e) => !links.some((l) => l.ref === e.ref))], provenance: { ...next.provenance!, ...(review?.state === "question" && { review }) } };
        (free.interaction.observations ??= []).push(moved);
        kept.set(free, moved);
        report.observations.updated++;
      } else if (to[0]) {
        const into = (kept.get(to[0]) ?? existingFor(to[0]))!;
        folded.set(o.id, into.id);
        const pinned = pinnedIn(to[0]);
        into.evidence = [...(into.evidence ?? []).filter((e) => !pinned.some((p) => p.ref === e.ref)), ...pinned];
        relink(into, to[0], (e) => !keysFor.has(e.ref) || !!e.pinned);
      }
    }
    return kept;
  }

  const drafted: Array<{ group: Group; observation: Observation }> = [];
  for (const group of groups.values()) {
    const [firstHash, lastHash] = [linksOf(group)[0]!.ref, linksOf(group).at(-1)!.ref];
    const observations = (group.interaction.observations ??= []);
    const existingObs = settled.get(group) ?? existingFor(group);
    if (existingObs) {
      // Only the newest exchange is linked (as latest); one already linked means this traffic was seen before.
      const linked = new Set((existingObs.evidence ?? []).map((e) => e.ref));
      if (linked.has(lastHash) || (options.before && group.items.some(({ item }) => linked.has(item.exchange.hash)))) {
        report.observations.unchanged++;
        continue;
      }
      existingObs.evidence = [...(existingObs.evidence ?? []).filter((e) => e.role !== "latest" || e.pinned), { ref: lastHash, role: "latest" }];
      if (!existingObs.evidence.some((e) => e.role === "first")) existingObs.evidence.unshift({ ref: firstHash, role: "first" });
      if (existingObs.provenance) existingObs.provenance.evidence = [...new Set(existingObs.evidence.map((e) => e.ref))];
      if (group.shape && existingObs.response && !existingObs.response.body) existingObs.response.body = { shape: group.shape };
      report.observations.updated++;
      continue;
    }
    const observation = observe(group, newId("observation"));
    observations.push(observation);
    drafted.push({ group, observation });
    report.observations.created++;
  }
  askAboutConflicts([...groups.values()], drafted);
  // One Interaction for each kind of message that a WebSocket carried, with an Observation for each State and result.
  const socketItems = new Map<string, { interaction: Interaction; stateId: string; disposition: Disposition; path: string; hashes: string[]; body?: JsonValue; replies: JsonValue[]; signature?: NonNullable<Observation["response"]>["signature"] }>();
  for (const { item, protocol } of placed) {
    if (!item.socket) continue;
    const scope = scopeOf(item.url.toString());
    const path = relativePath(item.url, scope.baseUrl ?? item.url.origin);
    const words = wordsIn(path, wordsOf.get(scope.id) ?? new Map()).map(([i]) => i);
    const { template } = inferPathTemplate(path, words);
    const subprotocol = headerValue(item.raw.response?.headers, "sec-websocket-protocol");
    for (const kind of messageKinds(item.raw)) {
      let interaction = graph.interfacesOn(scope.id).filter((i) => i.protocol === "websocket").flatMap((i) => graph.interactionsOf(i.id)).find((i) => isKind(i, kind, path) || isKind(i, kind, template));
      if (interaction) mergeMessages(interaction, kind, isOwn(interaction));
      else {
        const iface = interfaceFor(scope, protocol, item.exchange.hash);
        const representation = socketRepresentation(kind, path, words, subprotocol);
        interaction = add<Interaction>({
          $schema: schemaUrl("core/interaction.json"),
          id: newId("interaction"),
          interfaceRef: iface.id,
          name: `${kind.direction === "client-to-server" ? "Send" : "Receive"} ${kind.messageName} at ${representation.path}`,
          protocol,
          representation: representation as Interaction["representation"],
          ...(kind.direction === "server-to-client" ? { safety: "safe" as const } : {}),
          provenance: provenance(source, sourceRef, [item.exchange.hash], 0.8),
        });
        createdInteractions.add(interaction.id);
      }
      const iface = graph.get(interaction.interfaceRef) as Interface;
      for (const s of item.schemes) if (!(iface.authSchemeRefs ?? []).includes(s)) iface.authSchemeRefs = [...(iface.authSchemeRefs ?? []), s];
      for (const [disposition, result] of kind.results) {
        readings.set(socketReading(item.exchange.hash, interaction, disposition), readingOf(item, interaction, scope, disposition));
        const key = JSON.stringify([interaction.id, item.stateId, disposition]);
        const group = socketItems.get(key) ?? socketItems.set(key, { interaction, stateId: item.stateId!, disposition, path, hashes: [], ...(result.body !== undefined ? { body: result.body } : {}), replies: [], ...(result.signature ? { signature: result.signature } : {}) }).get(key)!;
        group.replies.push(...result.replies);
        if (!group.hashes.includes(item.exchange.hash)) group.hashes.push(item.exchange.hash);
      }
    }
  }
  if (options.before) moveSocketObservations(options.before);
  /** After a decision about a session: what a WebSocket of that session showed belongs to its new State. */
  function moveSocketObservations(earlier: ReadonlyMap<string, Reading>): void {
    for (const interaction of new Set([...socketItems.values()].map((g) => g.interaction))) {
      for (const o of [...(interaction.observations ?? [])]) {
        const was = new Map((o.evidence ?? []).map((e) => [e.ref, earlier.get(socketReading(e.ref, interaction, o.disposition!))] as const));
        const is = new Map([...was.keys()].map((h) => [h, readings.get(socketReading(h, interaction, o.disposition!))] as const));
        const go = [...was.keys()].filter((h) => was.get(h) && is.get(h) && was.get(h)!.state !== is.get(h)!.state);
        if (!go.length) continue;
        report.observations.updated++;
        const to = placed.find(({ item }) => item.exchange.hash === go[0])!.item.stateId!;
        if (go.length < was.size) {
          o.evidence = o.evidence!.filter((e) => !go.includes(e.ref));
          if (o.provenance?.evidence) o.provenance.evidence = [...new Set(o.evidence.map((e) => e.ref))];
          continue;
        }
        const into = interaction.observations!.find((x) => x !== o && x.stateRef === to && x.disposition === o.disposition);
        if (into) {
          folded.set(o.id, into.id);
          interaction.observations = interaction.observations!.filter((x) => x !== o);
          continue;
        }
        const from = (graph.get(o.stateRef) as State | undefined)?.name;
        if (from && o.name?.startsWith(`${from}, `)) o.name = `${(graph.get(to) as State).name}${o.name.slice(from.length)}`;
        o.stateRef = to;
      }
    }
  }
  for (const g of socketItems.values()) {
    const observations = (g.interaction.observations ??= []);
    // A message without an answer says nothing when another one of its kind got one.
    if (g.disposition === "other" && ([...socketItems.values()].some((x) => x !== g && x.interaction === g.interaction && x.stateId === g.stateId) || observations.some((o) => o.stateRef === g.stateId && o.disposition !== "other"))) continue;
    const [firstHash, lastHash] = [g.hashes[0]!, g.hashes.at(-1)!];
    const have = observations.find((o) => o.stateRef === g.stateId && o.disposition === g.disposition);
    // Somebody may have corrected the result since the import. Planning the same messages again does not bring the old one back.
    if (!have && options.before && !createdInteractions.has(g.interaction.id) && g.hashes.every((h) => options.before!.get(socketReading(h, g.interaction, g.disposition))?.state === readings.get(socketReading(h, g.interaction, g.disposition))!.state)) continue;
    if (have) {
      if (have.evidence?.some((e) => e.ref === lastHash || (options.before && g.hashes.includes(e.ref)))) {
        report.observations.unchanged++;
        continue;
      }
      have.evidence = [...(have.evidence ?? []).filter((e) => e.role !== "latest" || e.pinned), { ref: lastHash, role: "latest" }];
      if (!have.evidence.some((e) => e.role === "first")) have.evidence.unshift({ ref: firstHash, role: "first" });
      if (have.provenance) have.provenance.evidence = [...new Set(have.evidence.map((e) => e.ref))];
      report.observations.updated++;
      continue;
    }
    const fromClient = (g.interaction.representation as WebsocketRepresentation).direction !== "server-to-client";
    const inputs = fromClient ? messageInputs(g.interaction, g.path, g.body, SECRET_INPUT) : [];
    const shape = shapeOfAll(g.replies);
    const evidence = [{ ref: firstHash, role: "first" as const }, ...(lastHash !== firstHash ? [{ ref: lastHash, role: "latest" as const }] : [])];
    observations.push({
      id: newId("observation"),
      name: `${(graph.get(g.stateId) as State).name}, ${!fromClient ? "received" : g.disposition === "other" ? "no answer" : g.disposition === "allowed" ? "answered" : g.disposition}`,
      stateRef: g.stateId,
      ...(inputs.length ? { inputs } : {}),
      ...(shape ? { response: { contentType: "application/json", body: { shape }, ...(g.signature ? { signature: g.signature } : {}) } } : {}),
      disposition: g.disposition,
      evidence,
      provenance: provenance(source, sourceRef, evidence.map((e) => e.ref), 0.9),
    });
    report.observations.created++;
  }
  if (folded.size) graph = new Graph(graph.all().map((d) => withReplaced(d, folded)));

  const removed = new Set<string>();
  if (options.before) {
    // What a decision left without a request goes, when an import made it.
    const fromImport = (d: { provenance?: Provenance } | undefined) => /^wasms import (har|burp)$/.test(d?.provenance?.source ?? "");
    const had = new Map(existing.filter((d) => d.id.startsWith("int_")).map((d) => [d.id, (d as Interaction).observations?.length ?? 0]));
    for (const i of graph.interactions) if (had.get(i.id) && !i.observations?.length && fromTraffic(i)) removed.add(i.id);
    const rest = new Graph(graph.all().filter((d) => !removed.has(d.id)));
    const sent = new Set([...options.before.values()].map((r) => r.state));
    const sends = new Set([...readings.values()].map((r) => r.state));
    for (const s of rest.states) if (sent.has(s.id) && !sends.has(s.id) && fromImport(s) && !s.provenance?.verified && !rest.edgesOf(s.id).incoming.some((e) => e.kind === "reference")) removed.add(s.id);
    if (removed.size) graph = new Graph(graph.all().filter((d) => !removed.has(d.id)));
  }

  // A request that found nothing is a guess, not a part of the application, unless the model knew the path before.
  const unlinked = new Set<string>();
  if (!options.keepNotFound) {
    const missing = (status: number | undefined) => status === 404 || status === 410;
    // Beginnings of paths that worked, by State. /orders/42/export that is missing says something about the route only when the State can read order 42.
    // A redirect, mostly to a login page, does not show that.
    const worked = new Set<string>();
    const start = (item: Item, path: string, length: number) => JSON.stringify([item.stateId, item.url.origin, path.replace(/(.)\/$/, "$1").split("/").slice(0, length)]);
    for (const { item } of placed) {
      const status = item.raw.response?.status ?? 0;
      if (status < 100 || (status >= 300 && status !== 304)) continue;
      for (let n = item.url.pathname.split("/").length; n > 1; n--) worked.add(start(item, item.url.pathname, n));
    }
    const aboutRoute = (g: Group) => {
      const last = ((g.interaction.representation as { path?: string }).path ?? "").split("?")[0]!.split("/").reduce((at, s, n) => (/\{[^{}]+\}/.test(s) ? n : at), -1);
      return g.items.every(({ item, path }) => last < 0 || worked.has(start(item, item.url.pathname, item.url.pathname.split("/").length - path.split("/").length + last + 1)));
    };
    const doubtful = new Set([...groups.values()].filter((g) => missing(g.status) && !aboutRoute(g)).map((g) => g.interaction.id));
    // An address is there when any method got another answer. Then a 404 says that the server does not offer this one.
    // Many servers answer OPTIONS alike for every path, so it does not count.
    const addressFor = (i: Interaction) => `${(graph.get(i.interfaceRef) as Interface).targetScopeRef} ${normalizePathTemplate((i.representation as { path?: string }).path ?? "")}`;
    const onlyMissing = (i: Interaction) => !!i.observations?.length && i.observations.every((o) => missing(o.response?.status));
    const there = new Set(graph.interactions.filter((i) => (i.representation as { method?: string }).method !== "OPTIONS" && !onlyMissing(i)).map(addressFor));
    const nothing = [...createdInteractions].map((id) => graph.get(id) as Interaction).filter((i) => onlyMissing(i) && !doubtful.has(i.id) && !there.has(addressFor(i)));
    if (nothing.length) {
      const gone = new Set(nothing.map((i) => i.id));
      const kept = new Set([...groups.values()].filter((g) => !gone.has(g.interaction.id)).flatMap((g) => g.items.map((m) => m.item.exchange.hash)));
      for (const i of items) if (i.socket) kept.add(i.exchange.hash);
      for (const g of groups.values()) if (gone.has(g.interaction.id)) for (const m of g.items) if (!kept.has(m.item.exchange.hash)) unlinked.add(m.item.exchange.hash);
      report.observations.created -= nothing.reduce((n, i) => n + i.observations!.length, 0);
      // Interfaces and Target Scopes that were made for these requests alone go as well.
      for (const i of graph.interfaces) if (created.has(i.id) && graph.interactionsOf(i.id).every((x) => gone.has(x.id))) gone.add(i.id);
      for (const s of graph.targetScopes) if (created.has(s.id) && graph.interfacesOn(s.id).every((x) => gone.has(x.id))) gone.add(s.id);
      graph = new Graph(graph.all().filter((d) => !gone.has(d.id)));
      for (const [hash, at] of places) if (gone.has(at.interaction)) places.delete(hash) && readings.delete(hash);
      // What else was made from such a request gets one that stays. A State or an Auth Scheme that is in no other request goes too:
      // its request would be stored without an Interaction.
      const stays = items.filter((i) => !unlinked.has(i.exchange.hash));
      const dropped = new Set<string>();
      for (const prefix of ["st_", "auth_", ""]) {
        for (const id of created) {
          const doc = graph.get(id);
          const from = (doc as { provenance?: Provenance } | undefined)?.provenance;
          if (!doc || dropped.has(id) || !id.startsWith(prefix) || !from?.evidence?.some((h) => unlinked.has(h as string))) continue;
          const other = stays.find((i) => (id.startsWith("st_") ? i.stateId === id : id.startsWith("auth_") ? i.schemes.has(id) : id.startsWith("tgt_") ? scopeOf(i.url.toString())?.id === id : true));
          from.evidence = [...new Set(from.evidence.flatMap((h) => (!unlinked.has(h as string) ? [h] : other ? [other.exchange.hash] : [])))];
          if (from.evidence.length) continue;
          delete from.evidence;
          if (prefix && graph.edgesOf(id).incoming.every((e) => e.kind !== "reference" || dropped.has(e.owner))) dropped.add(id);
        }
      }
      if (dropped.size) graph = new Graph(graph.all().filter((d) => !dropped.has(d.id)));
      const names = nothing.map((i) => i.name ?? i.id).sort();
      report.notes.push(`Left out ${nothing.length} ${nothing.length === 1 ? "address" : "addresses"} that answered only 404 or 410: ${names.slice(0, 8).join(", ")}${names.length > 8 ? ` and ${names.length - 8} more` : ""}. Import the captures of all States together, because another State may have found one.`);
    }
  }
  const linkedExchanges = [...exchanges.values()].filter((e) => !unlinked.has(e.hash));
  report.exchanges = linkedExchanges.length;

  // Imports used to put all operations at one address into one Interaction. It goes when this capture holds everything it
  // was made from, nobody has worked on it, and nothing else refers to it.
  const covering = [...before.keys()].map((id) => graph.get(id)).filter((d): d is Interaction => !!d && d.id.startsWith("int_") && (d as Interaction).protocol === "rest" && !(d as Interaction & { representation: { discriminator?: unknown } }).representation.discriminator);
  for (const old of covering) {
    const refs = evidenceOf(old);
    const sent = refs.filter((h) => operations.has(h));
    if (!sent.length) continue;
    const free = untouched(old) && (old.observations ?? []).every((o) => !o.provenance?.verified && /^wasms import /.test(o.provenance?.source ?? "")) && graph.edgesOf(old.id).incoming.every((e) => e.owner === old.id || e.kind !== "reference");
    if (free && sent.length === refs.length) {
      removed.add(old.id);
      report.notes.push(`Replaced ${old.name} by an Interaction for each operation that is sent there.`);
    } else report.notes.push(`Left ${old.name} as it is, ${free ? "because this capture lacks requests that it was made from" : "because somebody has worked on it"}. The operations that are sent there now have Interactions of their own.`);
  }
  if (removed.size) graph = new Graph(graph.all().filter((d) => !removed.has(d.id)));
  for (const iface of graph.interfaces) {
    const empty = before.has(iface.id) && !graph.interactionsOf(iface.id).length && existing.some((d) => removed.has(d.id) && (d as Interaction).interfaceRef === iface.id);
    if (empty && /^wasms import /.test(iface.provenance?.source ?? "") && !iface.provenance?.verified && graph.edgesOf(iface.id).incoming.every((e) => e.kind !== "reference")) removed.add(iface.id);
  }
  if (removed.size) graph = new Graph(graph.all().filter((d) => !removed.has(d.id)));

  // What an Interaction does, where a path parameter's Entity says so (infer-operation.ts).
  const does = operationsNote(inferOperations(graph));
  if (does) report.notes.push(does);

  // ----- 9. what changed -----
  const documents: WasmsDocument[] = [];
  for (const [id, { doc }] of graph.documents) {
    if (!before.has(id)) {
      documents.push(doc);
      count(report.created, typeName(doc));
    } else if (canonicalJson(doc) !== before.get(id)) {
      documents.push(doc);
      count(report.updated, typeName(doc));
    }
  }
  const deleted = [...replaced.keys(), ...removed];
  for (const id of deleted) count(report.deleted, typeName(existing.find((d) => d.id === id)!));
  if (!options.unchecked) report.mapping = await checkMapping(graph, linkedExchanges);
  return { documents, deleted, exchanges: linkedExchanges, readings, placed: places, report };
}

/** The start of the hash of a session value, by which a person or a model names the session. */
/** Headers and query parameters that look like they say who sends a request, in requests that count as Anonymous. */
function credentialsOf(items: Item[], schemes: AuthScheme[]): Credential[] {
  const known = new Set(schemes.flatMap((s) => [...(s.sessionIdentifiers ?? []), ...(s.companionTokens ?? []).flatMap((t) => [t.sendAs, ...(t.alsoAcceptedAs ?? [])])]).map((p) => `${p.location} ${p.name.toLowerCase()}`));
  const found = new Map<string, Credential & { seen: Set<string> }>();
  for (const { raw, url, exchange } of items) {
    const sent = [
      ...raw.request.headers.filter((h) => CREDENTIAL_HEADER.test(h.name)).map((h) => ({ in: "header" as const, ...h })),
      ...[...url.searchParams].filter(([name]) => CREDENTIAL_QUERY.test(name)).map(([name, value]) => ({ in: "query" as const, name, value })),
    ];
    const counted = new Set<string>();
    for (const p of sent) {
      const key = `${p.in} ${p.name.toLowerCase()}`;
      // Bearer and Basic have Auth Schemes of their own.
      if (!p.value || NO_CREDENTIAL.test(p.name) || (known.has(key) && p.name.toLowerCase() !== "authorization")) continue;
      const c = found.get(key) ?? found.set(key, { in: p.in, name: p.name, requests: 0, values: 0, exchange: exchange.hash, seen: new Set() }).get(key)!;
      if (!counted.has(key)) c.requests++;
      counted.add(key);
      c.values = c.seen.add(p.value).size;
    }
  }
  return [...found.values()].map(({ seen: _, ...c }) => c).sort((a, b) => b.requests - a.requests);
}

/** What a report says of a Credential. `exchange` is how to name the one that shows it. */
export const describeCredential = (c: Credential, exchange: string): string =>
  `${c.requests} request${c.requests === 1 ? "" : "s"} that count${c.requests === 1 ? "s" : ""} as Anonymous send${c.requests === 1 ? "s" : ""} the ${c.in === "header" ? "header" : "query parameter"} ${c.name} (${c.values} value${c.values === 1 ? "" : "s"}, such as ${exchange}).`;

export const sessionLabel = (hash: string) => hash.slice(7, 15);

/** The first and the last exchange of a group. */
function linksOf(group: { items: Array<{ item: Item }> }): NonNullable<Observation["evidence"]> {
  const [first, last] = [group.items[0]!.item.exchange.hash, group.items.at(-1)!.item.exchange.hash];
  return first === last ? [{ ref: first, role: "first" }] : [{ ref: first, role: "first" }, { ref: last, role: "latest" }];
}

/** Links an Observation to the first and the last exchange of its group, beside the links to keep. */
function relink(o: Observation, group: Parameters<typeof linksOf>[0], keep: (e: NonNullable<Observation["evidence"]>[number]) => boolean): void {
  const kept = (o.evidence ?? []).filter(keep);
  o.evidence = [...kept, ...linksOf(group).filter((e) => !kept.some((k) => k.ref === e.ref))];
  if (o.provenance?.evidence) o.provenance.evidence = [...new Set(o.evidence.map((e) => e.ref))];
}

/** Asks a person when one State got through with a request, and was refused with the same one. */
function askAboutConflicts(groups: Array<{ interaction: Interaction; stateId: string; disposition: Disposition; items: Array<{ item: Item }> }>, drafted: Array<{ group: (typeof groups)[number]; observation: Observation }>): void {
  const kindOf = (d: Disposition) => (d === "allowed" ? "in" : d === "denied" || d === "unauthenticated" ? "out" : undefined);
  const requestOf = ({ raw }: Item) => canonicalJson([raw.request.method, raw.request.url, raw.request.postData?.text ?? ""]);
  const seen = new Map<string, Array<{ group: (typeof groups)[number]; hash: string }>>();
  for (const group of groups) {
    if (!kindOf(group.disposition)) continue;
    for (const { item } of group.items) {
      const key = canonicalJson([group.interaction.id, group.stateId, requestOf(item)]);
      (seen.get(key) ?? seen.set(key, []).get(key)!).push({ group, hash: item.exchange.hash });
    }
  }
  for (const all of seen.values()) {
    const [a] = all;
    const b = all.find((x) => kindOf(x.group.disposition) !== kindOf(a!.group.disposition));
    if (!b) continue;
    // Asked once, when the result is new.
    for (const [mine, other] of [[b, a!], [a!, b]] as const) {
      const fact = drafted.find((d) => d.group === mine.group)?.observation;
      if (!fact) continue;
      fact.provenance!.review ??= { state: "question", note: `The same request gave this result (${mine.hash.slice(0, 19)}) and ${other.group.disposition} (${other.hash.slice(0, 19)}). What decides which?` };
      break;
    }
  }
}

/** A request's parameters with the names that were decided for segments of its path. */
function withNames(scaffold: ReturnType<typeof requestParameters>, names: Map<number, string>): ReturnType<typeof requestParameters> {
  if (!names.size) return scaffold;
  const taken = new Set(names.values());
  const renamed = new Map<string, string>();
  const template = scaffold.template
    .split("/")
    .map((segment, n) => {
      const name = /^\{([^{}]+)\}$/.exec(segment)?.[1];
      if (!name) return segment;
      let next = names.get(n) ?? name;
      for (let k = 2; !names.has(n) && taken.has(next); k++) next = `${name}${k}`;
      taken.add(next);
      renamed.set(name, next);
      return `{${next}}`;
    })
    .join("/");
  return { ...scaffold, template, parameters: scaffold.parameters.map((p) => (p.in === "path" ? { ...p, name: renamed.get(p.name) ?? p.name } : p)) };
}

const evidenceOf = (i: Interaction): string[] => [...new Set([i.provenance, ...(i.observations ?? [])].flatMap((x) => (x?.evidence ?? []).map((e) => (typeof e === "string" ? e : e.ref))))];

/** The first field of a GraphQL answer, which says whether there is one. */
function topField(i: Interaction): string | undefined {
  const document = i.protocol === "graphql" ? (i.representation as GraphqlRepresentation).document : undefined;
  return document && readGraphql({ method: "POST", url: "", headers: [{ name: "content-type", value: "application/json" }], body: JSON.stringify({ query: document, operationName: (i.representation as GraphqlRepresentation).operationName }) })?.fields[0];
}

/** Whether a status says little about the path: it names nothing, or the server failed. */
const refused = (status: number) => NOT_FOUND.has(status) || status >= 500;

/**
 * Whether a template of an earlier import would take a word for an id, as /issues/{issueId} would the page /issues/gantt.
 * Its ids look like ids, or are among the known words. A template that somebody wrote takes any value.
 * `path` has the parameters that were decided for it.
 */
function takesWordForId(i: Interaction, template: string, path: string, words: PathWords, isNew: boolean): boolean {
  if (!fromTraffic(i)) return false;
  const known = new Map(wordsIn(path, words));
  const segments = path.split("/");
  return template.split("/").some((t, n) => {
    const name = /^\{([^{}]+)\}$/.exec(t)?.[1];
    if (!name || !segments[n] || known.has(n) || !isWord(segments[n])) return false;
    const among = words.get(prefixOf(path, n, words));
    return isNew || (i.observations ?? []).some((o) => o.inputs?.some((x) => x.parameter === name && (!isWord(String(x.literal)) || among?.has(String(x.literal)))));
  });
}

function typeName(doc: WasmsDocument): string {
  const schema = (doc as { $schema?: string }).$schema ?? "";
  return schema.slice(schema.lastIndexOf("/") + 1).replace(/\.json$/, "");
}

/** The attributes with which responses set a cookie, for a scheme's session identifier. */
function cookieAttributes(items: Item[], name: string): Pick<Identifier, "cookie"> {
  for (const { raw } of items) {
    for (const h of raw.response?.headers ?? []) {
      if (h.name.toLowerCase() !== "set-cookie") continue;
      // One that is cleared is left out, and often lacks the attributes.
      if (responseCookies({ ...raw, response: { ...raw.response!, cookies: undefined, headers: [h] } } as HarEntry)[0]?.name !== name) continue;
      // As browsers read them: the last of a name counts, a dot before the domain does not, and a path starts with a slash.
      const attrs = new Map(h.value.split(";").slice(1).map((a) => [a.split("=")[0]!.trim().toLowerCase(), a.includes("=") ? a.slice(a.indexOf("=") + 1).trim() : ""]));
      const sameSite = attrs.get("samesite")?.toLowerCase();
      const domain = attrs.get("domain")?.replace(/^\./, "").toLowerCase();
      const path = attrs.get("path");
      return {
        cookie: {
          sameSite: sameSite === "strict" || sameSite === "lax" || sameSite === "none" ? sameSite : "unset",
          secure: attrs.has("secure"),
          httpOnly: attrs.has("httponly"),
          ...(domain ? { domain } : {}),
          ...(path?.startsWith("/") ? { path } : {}),
        },
      };
    }
  }
  return {};
}

/** Anti-CSRF tokens: cookies whose value a request echoes in a header, and values that a page holds and a request sends back. */
function inferCompanionTokens(items: Item[]): NonNullable<AuthScheme["companionTokens"]> {
  const tokens: NonNullable<AuthScheme["companionTokens"]> = [];
  const names = new Set(items.flatMap((i) => responseCookies(i.raw).map((c) => c.name)).filter((n) => CSRF_NAME.test(n)));
  for (const name of names) {
    // The request header that echoes the cookie's value.
    let sendAs: string | undefined;
    for (const item of items) {
      const value = requestCookies(item.raw).find((c) => c.name === name)?.value;
      if (!value) continue;
      sendAs = item.raw.request.headers.find((h) => h.value === value && h.name.toLowerCase() !== "cookie")?.name;
      if (sendAs) break;
    }
    if (sendAs) tokens.push({ name, purpose: "csrf", issuedIn: { location: "cookie", name }, sendAs: { location: "header", name: sendAs }, appliesTo: "state-changing" });
  }
  const fromPage = pageToken(items.map((i) => ({ raw: i.raw, html: /html/.test(responseMime(i.raw) ?? ""), text: () => responseText(i.raw) })));
  // A page can also hold the value of the cookie, which is then one token.
  if (fromPage && !tokens.length) tokens.push(fromPage);
  return tokens;
}

/**
 * Auth Schemes for a model that has none, from what the traffic shows: session
 * cookies sent back after a response set them, Bearer and Basic Authorization
 * headers, and anti-CSRF cookies echoed in a request header.
 */
function inferAuthSchemes(items: Item[], appId: string, source: string, sourceRef: string | undefined, report: ImportReport): AuthScheme[] {
  const schemes: AuthScheme[] = [];
  // Cookies: set by a response, then sent back.
  const set = new Map<string, { httpOnly: boolean; evidence: string; rotatedMidSession: boolean }>();
  const sentBack = new Set<string>();
  for (const item of items) {
    const carried = new Map(requestCookies(item.raw).map((c) => [c.name, c.value]));
    for (const name of carried.keys()) if (set.has(name)) sentBack.add(name);
    for (const c of responseCookies(item.raw)) {
      const seen = set.get(c.name);
      const rotated = !!carried.get(c.name) && carried.get(c.name) !== c.value && !loginUser(item.raw);
      if (!seen) set.set(c.name, { httpOnly: !!c.httpOnly, evidence: item.exchange.hash, rotatedMidSession: rotated });
      else seen.rotatedMidSession ||= rotated;
    }
  }
  const sessionCookies = [...set].filter(([name, info]) => sentBack.has(name) && !CSRF_NAME.test(name) && (info.httpOnly || SESSION_COOKIE.test(name)));
  const any401 = items.some((i) => i.raw.response?.status === 401);
  const unauthenticated = any401 ? { unauthenticatedSignature: [{ condition: "$statusCode == 401" }] } : {};
  if (sessionCookies.length) {
    const companionTokens = inferCompanionTokens(items);
    const names = sessionCookies.map(([name]) => name);
    schemes.push({
      $schema: schemaUrl("core/auth-scheme.json"),
      id: newId("authScheme"),
      applicationRef: appId,
      name: `Session cookie ${names.join(", ")}`,
      description: `Inferred from imported traffic: ${names.join(" and ")} ${names.length === 1 ? "is" : "are"} set by the server and sent back on later requests.${companionTokens.length ? ` ${companionTokens.map((t) => (t.issuedIn?.location === "cookie" ? `${t.name} is echoed in ${t.sendAs.name}` : `${t.name} comes from a page and is sent back in the ${t.sendAs.location}`)).join("; ")}.` : ""}`,
      type: "session-cookie",
      sessionIdentifiers: sessionCookies.map(([name, info]) => ({ location: "cookie" as const, name, rotation: info.rotatedMidSession ? ("per-response" as const) : ("on-login" as const), ...cookieAttributes(items, name) })),
      ...(companionTokens.length ? { companionTokens } : {}),
      ...unauthenticated,
      provenance: provenance(source, sourceRef, [sessionCookies[0]![1].evidence], 0.6),
    });
  }
  const authHeaders = items.map((i) => ({ item: i, value: headerValue(i.raw.request.headers, "authorization") ?? "" }));
  const bearer = authHeaders.find((a) => /^bearer\s+/i.test(a.value));
  if (bearer) {
    schemes.push({
      $schema: schemaUrl("core/auth-scheme.json"),
      id: newId("authScheme"),
      applicationRef: appId,
      name: "Bearer token",
      description: "Inferred from imported traffic: requests carry Authorization: Bearer.",
      type: "bearer-token",
      sessionIdentifiers: [{ location: "header", name: "Authorization", valuePrefix: bearer.value.slice(0, bearer.value.search(/\s/) + 1) }],
      ...unauthenticated,
      provenance: provenance(source, sourceRef, [bearer.item.exchange.hash], 0.6),
    });
  }
  const basic = authHeaders.find((a) => /^basic\s+/i.test(a.value));
  if (basic) {
    schemes.push({
      $schema: schemaUrl("core/auth-scheme.json"),
      id: newId("authScheme"),
      applicationRef: appId,
      name: "HTTP Basic",
      description: "Inferred from imported traffic: requests carry Authorization: Basic.",
      type: "basic",
      sessionIdentifiers: [{ location: "header", name: "Authorization", valuePrefix: basic.value.slice(0, basic.value.search(/\s/) + 1) }],
      ...unauthenticated,
      provenance: provenance(source, sourceRef, [basic.item.exchange.hash], 0.6),
    });
  }
  for (const s of schemes) report.notes.push(`Inferred Auth Scheme "${s.name}" (${s.type}); review it.`);
  return schemes;
}
