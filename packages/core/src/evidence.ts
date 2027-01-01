// Evidence exchanges (docs/evidence.md): HAR 1.2 entries, trimmed at ingest
// (and redacted when the caller asks), addressed by sha256 of their canonical form.
import { schemaUrl } from "./validate.js";
import { canonicalJson } from "./signature.js";
import type { ExpressionScope } from "./expressions.js";
import type { Exchange, HarEntry, HarHeader } from "./types.js";

export interface RetentionPolicy {
  /** Bodies larger than this are truncated (default 256 KiB). */
  maxBodyBytes: number;
  /** Do not store bodies of static or binary content (default true). */
  skipStaticBodies: boolean;
}

export const DEFAULT_RETENTION: RetentionPolicy = { maxBodyBytes: 256 * 1024, skipStaticBodies: true };

/**
 * What to replace with [REDACTED]. Nothing is redacted unless named here:
 * evidence is stored as captured by default (ADR 0022).
 */
export interface RedactionRules {
  /** Header names whose values are replaced (case-insensitive). CREDENTIAL_HEADERS is a ready-made list. */
  headers?: string[];
  /** Cookie names whose values are replaced, in requests and responses. */
  cookies?: string[];
  /** Replace every cookie value, in requests and responses. */
  allCookies?: boolean;
  /** Query parameter names whose values are replaced. */
  query?: string[];
  /** JSON Pointers into JSON request/response bodies whose values are replaced. */
  bodyPointers?: string[];
}

/** Headers that usually carry credentials, for callers that want to redact them. */
export const CREDENTIAL_HEADERS = ["authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key", "x-auth-token"];

export const REDACTED = "[REDACTED]";

const STATIC = /^(image|font|audio|video)\/|^application\/(octet-stream|zip|gzip|x-gzip|pdf|x-tar|x-7z-compressed|wasm)$|^text\/(css)$|^application\/(javascript|x-javascript)$|^text\/javascript$/;

export function isStaticContentType(mime: string | undefined): boolean {
  if (!mime) return false;
  return STATIC.test(mime.split(";")[0]!.trim().toLowerCase());
}

async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Canonical form used for hashing: timing fields removed, keys sorted. */
export function canonicalEntry(entry: HarEntry): string {
  const { startedDateTime: _s, time: _t, timings: _timings, ...rest } = entry as HarEntry & { timings?: unknown };
  return canonicalJson(rest);
}

export async function hashEntry(entry: HarEntry): Promise<string> {
  return `sha256:${await sha256Hex(canonicalEntry(entry))}`;
}

export async function hashText(text: string): Promise<string> {
  return `sha256:${await sha256Hex(text)}`;
}

function redactHeaders(headers: HarHeader[] | undefined, names: Set<string>, location: string, redactions: Exchange["redactions"] & object) {
  return (headers ?? []).map((h) => {
    if (!names.has(h.name.toLowerCase())) return h;
    redactions.push({ location, name: h.name, reason: "header" });
    return { ...h, value: REDACTED };
  });
}

function setPointer(root: unknown, pointer: string): boolean {
  const keys = pointer.split("/").slice(1).map((k) => k.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current = root as Record<string, unknown> | undefined;
  for (let i = 0; i < keys.length - 1; i++) {
    const next = current?.[keys[i]!];
    if (!next || typeof next !== "object") return false;
    current = next as Record<string, unknown>;
  }
  const last = keys[keys.length - 1];
  if (!current || last === undefined || !(last in current)) return false;
  current[last] = REDACTED;
  return true;
}

function redactJsonBody(text: string | undefined, pointers: string[], location: string, redactions: NonNullable<Exchange["redactions"]>): string | undefined {
  if (!text || !pointers.length) return text;
  try {
    const parsed = JSON.parse(text);
    let changed = false;
    for (const p of pointers) {
      if (setPointer(parsed, p)) {
        changed = true;
        redactions.push({ location, name: p, reason: "secret value" });
      }
    }
    return changed ? JSON.stringify(parsed) : text;
  } catch {
    return text;
  }
}

/** Replace the values the rules name. Returns a new entry; the input is not modified. */
export function redactEntry(entry: HarEntry, rules: RedactionRules = {}): { entry: HarEntry; redactions: NonNullable<Exchange["redactions"]> } {
  const redactions: NonNullable<Exchange["redactions"]> = [];
  const headerNames = new Set((rules.headers ?? []).map((h) => h.toLowerCase()));
  const cookieNames = new Set(rules.cookies ?? []);
  const queryNames = new Set(rules.query ?? []);
  const redactCookie = (location: string) => (c: { name: string; value: string }) => {
    if (!rules.allCookies && !cookieNames.has(c.name)) return c;
    redactions.push({ location, name: c.name, reason: "cookie" });
    return { ...c, value: REDACTED };
  };
  const e: HarEntry = structuredClone(entry);
  e.request.headers = redactHeaders(e.request.headers, headerNames, "request-header", redactions);
  if (e.request.cookies) e.request.cookies = e.request.cookies.map(redactCookie("request-cookie"));
  if (queryNames.size) {
    e.request.queryString = (e.request.queryString ?? []).map((q) => (queryNames.has(q.name) ? (redactions.push({ location: "request-query", name: q.name, reason: "secret value" }), { ...q, value: REDACTED }) : q));
    try {
      const url = new URL(e.request.url);
      for (const name of queryNames) if (url.searchParams.has(name)) url.searchParams.set(name, REDACTED);
      e.request.url = url.toString();
    } catch {
      /* keep url */
    }
  }
  if (e.request.postData?.text) e.request.postData.text = redactJsonBody(e.request.postData.text, rules.bodyPointers ?? [], "request-body", redactions);
  if (e.response) {
    e.response.headers = redactHeaders(e.response.headers, headerNames, "response-header", redactions);
    if (e.response.cookies) e.response.cookies = e.response.cookies.map(redactCookie("response-cookie"));
    if (e.response.content?.text) e.response.content.text = redactJsonBody(e.response.content.text, rules.bodyPointers ?? [], "response-body", redactions);
  }
  return { entry: e, redactions };
}

/** Cut text to at most maxBytes of UTF-8 without splitting a character. */
export function truncateUtf8(text: string, maxBytes: number): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= maxBytes) return text;
  let cut = maxBytes;
  while (cut > 0 && (bytes[cut]! & 0xc0) === 0x80) cut--;
  return new TextDecoder().decode(bytes.subarray(0, cut));
}

type Truncation = { part: "request-body" | "response-body"; originalSize: number; originalHash: string };

/** Apply the retention policy to both bodies: drop static ones, truncate large ones. */
export async function applyRetention(
  entry: HarEntry,
  policy: RetentionPolicy = DEFAULT_RETENTION,
): Promise<{ entry: HarEntry; truncated?: Truncation[]; bodyOmitted?: boolean }> {
  const e: HarEntry = structuredClone(entry);
  const truncated: Truncation[] = [];
  let bodyOmitted = false;
  const trim = async (holder: { text?: string; mimeType?: string } | undefined, part: Truncation["part"]) => {
    if (holder?.text === undefined) return;
    if (policy.skipStaticBodies && isStaticContentType(holder.mimeType)) {
      delete holder.text;
      bodyOmitted = true;
      return;
    }
    const size = new TextEncoder().encode(holder.text).length;
    if (size > policy.maxBodyBytes) {
      truncated.push({ part, originalSize: size, originalHash: await hashText(holder.text) });
      holder.text = truncateUtf8(holder.text, policy.maxBodyBytes);
    }
  };
  await trim(e.request.postData, "request-body");
  await trim(e.response?.content, "response-body");
  return { entry: e, ...(truncated.length ? { truncated } : {}), ...(bodyOmitted ? { bodyOmitted } : {}) };
}

/** Build a stored Exchange from a raw HAR entry: redact (only when rules are given), apply retention, hash. */
export async function toExchange(
  raw: HarEntry,
  options: { redaction?: RedactionRules; retention?: RetentionPolicy; source?: string; pinned?: boolean; state?: string } = {},
): Promise<Exchange> {
  const { entry: redacted, redactions } = options.redaction ? redactEntry(raw, options.redaction) : { entry: raw, redactions: [] };
  const { entry, truncated, bodyOmitted } = await applyRetention(redacted, options.retention);
  const exchange: Exchange = {
    $schema: schemaUrl("evidence/exchange.json"),
    hash: await hashEntry(entry),
    entry,
  };
  if (redactions.length) exchange.redactions = redactions;
  if (truncated) exchange.truncated = truncated;
  if (bodyOmitted) exchange.bodyOmitted = true;
  if (options.pinned) exchange.pinned = true;
  if (options.source) exchange.source = options.source;
  if (options.state) exchange.state = options.state;
  return exchange;
}

const cookiePairs = (header: string | undefined): Array<[string, string]> =>
  (header ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.includes("="))
    .map((part) => [part.slice(0, part.indexOf("=")).trim(), part.slice(part.indexOf("=") + 1).trim()]);

/** Header values by name. Repeated headers are joined with ", " (RFC 9110 5.3), except Set-Cookie, whose first value is kept. */
function headerMap(headers: HarHeader[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { name, value } of headers) {
    const key = Object.keys(out).find((k) => k.toLowerCase() === name.toLowerCase()) ?? name;
    if (key in out) {
      if (name.toLowerCase() !== "set-cookie") out[key] = `${out[key]}, ${value}`;
    } else out[key] = value;
  }
  return out;
}

/**
 * The expression scope of a recorded exchange (docs/expressions.md): `$request`, `$response`,
 * `$statusCode`, `$url` and `$method`, so Criteria can be tested against stored evidence.
 */
export function scopeFromExchange(entry: HarEntry): ExpressionScope {
  const { request, response } = entry;
  let url: URL | undefined;
  try {
    url = new URL(request.url);
  } catch {
    url = undefined;
  }
  const query: Record<string, string> = {};
  for (const q of request.queryString ?? []) if (!(q.name in query)) query[q.name] = q.value;
  if (url && !request.queryString?.length) for (const [k, v] of url.searchParams) if (!(k in query)) query[k] = v;
  const requestCookies: Record<string, string> = {};
  for (const c of request.cookies ?? []) requestCookies[c.name] = c.value;
  if (!request.cookies?.length) for (const h of request.headers) if (h.name.toLowerCase() === "cookie") for (const [k, v] of cookiePairs(h.value)) requestCookies[k] ??= v;
  const scope: ExpressionScope = {
    request: {
      method: request.method,
      url: request.url,
      path: url ? url.pathname : request.url,
      body: request.postData?.text ?? "",
      header: headerMap(request.headers),
      cookie: requestCookies,
      query,
    },
    url: request.url,
    method: request.method,
  };
  if (response) {
    const responseCookies: Record<string, string> = {};
    for (const c of response.cookies ?? []) responseCookies[c.name] = c.value;
    if (!response.cookies?.length)
      for (const h of response.headers) if (h.name.toLowerCase() === "set-cookie") { const [pair] = cookiePairs(h.value); if (pair) responseCookies[pair[0]] ??= pair[1]; }
    scope.response = { status: response.status, body: response.content?.text ?? "", header: headerMap(response.headers), cookie: responseCookies };
    scope.statusCode = response.status;
  }
  return scope;
}
