// Computed value functions (registry/computed-functions.json, docs/expressions.md).
// Semantics are exact so that other implementations can match them; the shared
// vectors in test-vectors/computed-functions.json are the reference.
import { DOMParser } from "@xmldom/xmldom";
import * as xpath from "xpath";
import { compileRegex } from "./criteria.js";
import { renderTemplate, type ExpressionScope, type ParsedExpression } from "./expressions.js";
import { canonicalJson } from "./signature.js";
import type { ComputedValue, JsonValue } from "./types.js";

export interface ComputeOptions {
  /** Clock for `now` (default: the system clock). */
  now?: () => Date;
  /** Source of random bytes for `uuid` and `random` (default: crypto.getRandomValues). */
  randomBytes?: (n: number) => Uint8Array;
}

export interface ComputeResult {
  value?: JsonValue;
  unresolved: ParsedExpression[];
  error?: string;
}

const enc = new TextEncoder();

/** Bytes of an argument value: strings as UTF-8, anything else as canonical JSON. */
export function valueBytes(value: JsonValue): Uint8Array<ArrayBuffer> {
  return new Uint8Array(enc.encode(typeof value === "string" ? value : canonicalJson(value)));
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

function base64(bytes: Uint8Array, variant: "standard" | "url"): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const std = btoa(bin);
  return variant === "url" ? std.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : std;
}

function encodeDigest(bytes: Uint8Array, encoding: string): string {
  switch (encoding) {
    case "hex":
      return hex(bytes);
    case "base64":
      return base64(bytes, "standard");
    case "base64url":
      return base64(bytes, "url");
    default:
      throw new Error(`unknown encoding '${encoding}'`);
  }
}

/** Percent-encode every byte except RFC 3986 unreserved characters (A–Z a–z 0–9 - . _ ~). */
export function percentEncode(text: string): string {
  let out = "";
  for (const b of enc.encode(text)) {
    const c = String.fromCharCode(b);
    out += /[A-Za-z0-9\-._~]/.test(c) ? c : `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

const ALPHABETS: Record<string, string> = {
  hex: "0123456789abcdef",
  digits: "0123456789",
  alnum: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
};

/** Characters from random bytes by rejection sampling: a byte b is used when b < 256 - (256 mod n). */
function randomString(length: number, alphabet: string, randomBytes: (n: number) => Uint8Array): string {
  const n = alphabet.length;
  const limit = 256 - (256 % n);
  let out = "";
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      if (b < limit) out += alphabet[b % n];
      if (out.length === length) break;
    }
  }
  return out;
}

function uuidV4(bytes: Uint8Array): string {
  const b = Uint8Array.from(bytes.subarray(0, 16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = hex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function pointerGet(value: JsonValue, pointer: string): JsonValue | undefined {
  if (pointer === "") return value;
  let current: JsonValue | undefined = value;
  for (const raw of pointer.slice(1).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(current)) current = /^(0|[1-9]\d*)$/.test(key) ? current[Number(key)] : undefined;
    else if (current !== null && typeof current === "object") current = (current as Record<string, JsonValue>)[key];
    else return undefined;
    if (current === undefined) return undefined;
  }
  return current;
}

/**
 * extract: take a value out of `from`.
 *   type "header": `path` is a header name, looked up case-insensitively in an object of headers.
 *   type "json-pointer": `path` is a JSON Pointer; a string `from` is parsed as JSON first.
 *   type "xpath": `path` is an XPath 1.0 expression over XML text, converted with string().
 * Without `type`: "header" when `path` does not start with "/", else "json-pointer" when `from`
 * is (or parses as) JSON, else "xpath". With `regex`, capture group 1 of its first match in the
 * result (or in `from` when there is no `path`) is the value.
 */
function extract(args: Record<string, JsonValue>): JsonValue | undefined {
  const from = args.from;
  const path = args.path as string | undefined;
  let value: JsonValue | undefined = from;
  if (path !== undefined) {
    let type = args.type as string | undefined;
    let parsed: JsonValue | undefined;
    if (!type) {
      if (!path.startsWith("/")) type = "header";
      else {
        try {
          parsed = typeof from === "string" ? (JSON.parse(from) as JsonValue) : from;
          type = "json-pointer";
        } catch {
          type = "xpath";
        }
      }
    }
    if (type === "header") {
      if (from === null || typeof from !== "object" || Array.isArray(from)) return undefined;
      const key = Object.keys(from).find((k) => k.toLowerCase() === path.toLowerCase());
      value = key === undefined ? undefined : from[key];
    } else if (type === "json-pointer") {
      if (parsed === undefined) parsed = typeof from === "string" ? (JSON.parse(from) as JsonValue) : from;
      value = pointerGet(parsed as JsonValue, path);
    } else if (type === "xpath") {
      if (typeof from !== "string") return undefined;
      let doc: unknown;
      try {
        doc = new DOMParser({ onError: () => undefined }).parseFromString(from, "text/xml");
      } catch {
        return undefined;
      }
      value = (xpath.select as (e: string, n: unknown) => unknown)(`string(${path})`, doc) as string;
    } else throw new Error(`unknown extract type '${type}'`);
  }
  if (value === undefined) return undefined;
  if (args.regex !== undefined) {
    const text = typeof value === "string" ? value : canonicalJson(value);
    const m = new RegExp(String(args.regex), "u").exec(text);
    return m?.[1];
  }
  return value;
}

const textOf = (value: JsonValue): string => (typeof value === "string" ? value : canonicalJson(value));

function base64Decode(text: string): string {
  const body = text.replace(/={1,2}$/, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*$/.test(body) || body.length % 4 === 1) throw new Error("not Base64 text");
  const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

/** A JSON number, or text written as one. */
function numberOf(value: JsonValue | undefined, name: string): number {
  if (typeof value === "string" && /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(value)) return Number(value);
  if (typeof value !== "number") throw new Error(`${name} is not a number`);
  return value;
}

function add(args: Record<string, JsonValue>): number {
  const terms = [numberOf(args.value, "value"), numberOf(args.by ?? 1, "by")];
  const sum = terms[0]! + terms[1]!;
  if ([...terms, sum].some((n) => Math.abs(n) > Number.MAX_SAFE_INTEGER)) throw new Error("the number is too large to add to exactly");
  return sum;
}

/** Compute a `computed` value. Unresolved arguments leave the value undefined and are reported. */
export async function computeValue(computed: ComputedValue, scope: ExpressionScope, options: ComputeOptions = {}): Promise<ComputeResult> {
  const unresolved: ParsedExpression[] = [];
  const args: Record<string, JsonValue> = {};
  for (const [name, arg] of Object.entries(computed.args ?? {})) {
    if ("literal" in arg) args[name] = arg.literal;
    else {
      const r = renderTemplate(arg.expression, scope);
      unresolved.push(...r.unresolved);
      if (r.value !== undefined) args[name] = r.value as JsonValue;
    }
  }
  if (unresolved.length) return { unresolved };
  const randomBytes = options.randomBytes ?? ((n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n)));
  const subtle = globalThis.crypto.subtle;
  try {
    switch (computed.fn) {
      case "sha256": {
        const digest = new Uint8Array(await subtle.digest("SHA-256", valueBytes(args.input ?? "")));
        return { value: encodeDigest(digest, String(args.encoding ?? "hex")), unresolved };
      }
      case "hmac": {
        const algorithm = { sha256: "SHA-256", sha1: "SHA-1", sha512: "SHA-512" }[String(args.algorithm ?? "sha256")];
        if (!algorithm) throw new Error(`unknown algorithm '${String(args.algorithm)}'`);
        if (args.key === undefined) throw new Error("hmac needs a key");
        const key = await subtle.importKey("raw", valueBytes(args.key), { name: "HMAC", hash: algorithm }, false, ["sign"]);
        const sig = new Uint8Array(await subtle.sign("HMAC", key, valueBytes(args.message ?? "")));
        return { value: encodeDigest(sig, String(args.encoding ?? "hex")), unresolved };
      }
      case "base64": {
        const variant = String(args.variant ?? "standard");
        if (variant !== "standard" && variant !== "url") throw new Error(`unknown variant '${variant}'`);
        return { value: base64(valueBytes(args.input ?? ""), variant), unresolved };
      }
      case "base64-decode":
        return { value: base64Decode(textOf(args.input ?? "")), unresolved };
      case "url-decode":
        // Decodes UTF-8 and throws on a broken escape; `+` stays.
        return { value: decodeURIComponent(textOf(args.input ?? "")), unresolved };
      case "replace": {
        if (args.regex === undefined) throw new Error("replace needs a regex");
        const regex = compileRegex(textOf(args.regex));
        const text = textOf(args.with ?? "");
        return { value: textOf(args.input ?? "").replace(new RegExp(regex.source, `${regex.flags}g`), () => text), unresolved };
      }
      case "add":
        return { value: add(args), unresolved };
      case "url-encode":
        return { value: percentEncode(typeof args.input === "string" ? args.input : canonicalJson(args.input ?? "")), unresolved };
      case "now": {
        const now = (options.now ?? (() => new Date()))();
        const format = String(args.format ?? "unix");
        if (format === "unix") return { value: Math.floor(now.getTime() / 1000), unresolved };
        if (format === "unix-ms") return { value: now.getTime(), unresolved };
        if (format === "iso8601") return { value: now.toISOString(), unresolved };
        throw new Error(`unknown format '${format}'`);
      }
      case "uuid":
        return { value: uuidV4(randomBytes(16)), unresolved };
      case "random": {
        const alphabet = ALPHABETS[String(args.alphabet ?? "alnum")];
        if (!alphabet) throw new Error(`unknown alphabet '${String(args.alphabet)}'`);
        const length = Number(args.length ?? 16);
        if (!Number.isInteger(length) || length < 1) throw new Error("length must be a positive integer");
        return { value: randomString(length, alphabet, randomBytes), unresolved };
      }
      case "extract":
        return { value: extract(args), unresolved };
      default:
        return { unresolved, error: `unknown function '${computed.fn}'${computed.fn.startsWith("x-") ? " (engine-provided)" : ""}` };
    }
  } catch (err) {
    return { unresolved, error: (err as Error).message };
  }
}
