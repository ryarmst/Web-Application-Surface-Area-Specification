// Evidence exchanges (docs/evidence.md): HAR 1.2 entries, redacted and
// trimmed at ingest, addressed by sha256 of their canonical form.
import { schemaUrl } from "./validate.js";
import { canonicalJson } from "./signature.js";
import type { Exchange, HarEntry, HarHeader } from "./types.js";

export interface RetentionPolicy {
  /** Bodies larger than this are truncated (default 256 KiB). */
  maxBodyBytes: number;
  /** Do not store bodies of static or binary content (default true). */
  skipStaticBodies: boolean;
}

export const DEFAULT_RETENTION: RetentionPolicy = { maxBodyBytes: 256 * 1024, skipStaticBodies: true };

export interface RedactionRules {
  /** Header names whose values are replaced (case-insensitive). */
  headers?: string[];
  /** Cookie names whose values are replaced. */
  cookies?: string[];
  /** Query parameter names whose values are replaced. */
  query?: string[];
  /** JSON Pointers into JSON request/response bodies whose values are replaced. */
  bodyPointers?: string[];
}

/** Headers redacted by default: credentials travel in them. */
export const DEFAULT_REDACTED_HEADERS = ["authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key", "x-auth-token"];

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
    redactions.push({ location, name: h.name, reason: "credential header" });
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

/** Redact credentials and secret values. Returns a new entry; the input is not modified. */
export function redactEntry(entry: HarEntry, rules: RedactionRules = {}): { entry: HarEntry; redactions: NonNullable<Exchange["redactions"]> } {
  const redactions: NonNullable<Exchange["redactions"]> = [];
  const headerNames = new Set([...DEFAULT_REDACTED_HEADERS, ...(rules.headers ?? [])].map((h) => h.toLowerCase()));
  const cookieNames = new Set(rules.cookies ?? []);
  const queryNames = new Set(rules.query ?? []);
  const e: HarEntry = structuredClone(entry);
  e.request.headers = redactHeaders(e.request.headers, headerNames, "request-header", redactions);
  e.request.cookies = (e.request.cookies ?? []).map((c) => (cookieNames.size === 0 || cookieNames.has(c.name) ? (redactions.push({ location: "request-cookie", name: c.name, reason: "session cookie" }), { ...c, value: REDACTED }) : c));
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
    e.response.cookies = (e.response.cookies ?? []).map((c) => (redactions.push({ location: "response-cookie", name: c.name, reason: "session cookie" }), { ...c, value: REDACTED }));
    if (e.response.content?.text) e.response.content.text = redactJsonBody(e.response.content.text, rules.bodyPointers ?? [], "response-body", redactions);
  }
  return { entry: e, redactions };
}

/** Apply the retention policy: drop static bodies, truncate large ones. */
export async function applyRetention(
  entry: HarEntry,
  policy: RetentionPolicy = DEFAULT_RETENTION,
): Promise<{ entry: HarEntry; truncated?: Exchange["truncated"]; bodyOmitted?: boolean }> {
  const e: HarEntry = structuredClone(entry);
  const content = e.response?.content;
  if (content?.text !== undefined) {
    if (policy.skipStaticBodies && isStaticContentType(content.mimeType)) {
      delete content.text;
      return { entry: e, bodyOmitted: true };
    }
    const size = new TextEncoder().encode(content.text).length;
    if (size > policy.maxBodyBytes) {
      const originalHash = await hashText(content.text);
      content.text = content.text.slice(0, policy.maxBodyBytes);
      return { entry: e, truncated: { part: "response-body", originalSize: size, originalHash } };
    }
  }
  const post = e.request.postData;
  if (post?.text !== undefined) {
    const size = new TextEncoder().encode(post.text).length;
    if (size > policy.maxBodyBytes) {
      const originalHash = await hashText(post.text);
      post.text = post.text.slice(0, policy.maxBodyBytes);
      return { entry: e, truncated: { part: "request-body", originalSize: size, originalHash } };
    }
  }
  return { entry: e };
}

/** Build a stored Exchange from a raw HAR entry: redact, apply retention, hash. */
export async function toExchange(
  raw: HarEntry,
  options: { redaction?: RedactionRules; retention?: RetentionPolicy; source?: string; pinned?: boolean } = {},
): Promise<Exchange> {
  const { entry: redacted, redactions } = redactEntry(raw, options.redaction);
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
  return exchange;
}
