// Burp Suite's XML export ("Save items" in Proxy history, Target site map or
// Logger), with requests and responses as raw HTTP, usually base64-encoded.
// Each item becomes a HAR 1.2 entry.
import { gunzipSync, inflateSync, brotliDecompressSync } from "node:zlib";
import { DOMParser } from "@xmldom/xmldom";
import type { HarEntry, HarHeader } from "@wasms/core";
import { ImportError } from "./har.js";

interface RawMessage {
  start: string;
  headers: HarHeader[];
  body: Buffer;
}

/** Splits raw HTTP bytes into the start line, headers (latin1) and body bytes. */
export function splitHttpMessage(bytes: Buffer): RawMessage {
  let end = bytes.indexOf("\r\n\r\n");
  let sep = 4;
  if (end < 0) {
    end = bytes.indexOf("\n\n");
    sep = 2;
  }
  const head = (end < 0 ? bytes : bytes.subarray(0, end)).toString("latin1");
  const body = end < 0 ? Buffer.alloc(0) : bytes.subarray(end + sep);
  const [start = "", ...lines] = head.split(/\r?\n/);
  const headers: HarHeader[] = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line) && headers.length) {
      headers.at(-1)!.value += ` ${line.trim()}`;
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    headers.push({ name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() });
  }
  return { start: start.trim(), headers, body };
}

const header = (headers: HarHeader[], name: string) => headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;

/** Decompressed bodies larger than this are kept compressed: a small response can expand without limit. */
export const MAX_DECODED_BODY = 64 * 1024 * 1024;

const parseUrl = (url: string): URL | undefined => (URL.canParse(url) ? new URL(url) : undefined);

function dechunk(body: Buffer): Buffer {
  const parts: Buffer[] = [];
  let at = 0;
  while (at < body.length) {
    const lineEnd = body.indexOf("\r\n", at);
    if (lineEnd < 0) break;
    const size = parseInt(body.subarray(at, lineEnd).toString("latin1").split(";")[0]!, 16);
    if (!(size > 0)) break; // the last chunk, or not a size
    parts.push(body.subarray(lineEnd + 2, lineEnd + 2 + size));
    at = lineEnd + 2 + size + 2;
  }
  return Buffer.concat(parts);
}

/** The body as the application sent it: chunked transfer coding and gzip, deflate or br content coding removed. */
function decodeBody(headers: HarHeader[], body: Buffer): Buffer {
  let out = /chunked/i.test(header(headers, "transfer-encoding") ?? "") ? dechunk(body) : body;
  const limit = { maxOutputLength: MAX_DECODED_BODY };
  const coding = (header(headers, "content-encoding") ?? "").toLowerCase().trim();
  try {
    if (coding === "gzip" || coding === "x-gzip") out = gunzipSync(out, limit);
    else if (coding === "deflate") out = inflateSync(out, limit);
    else if (coding === "br") out = brotliDecompressSync(out, limit);
  } catch {
    // Keep the bytes as they are when they do not decode, or decode to too much.
  }
  return out;
}

const TEXTUAL = /^text\/|[+/](json|xml|javascript|ecmascript|x-www-form-urlencoded|graphql)\b|^application\/(json|xml|javascript)/i;

function bodyContent(mimeType: string, bytes: Buffer): { text?: string; encoding?: string } {
  if (!bytes.length) return {};
  if (TEXTUAL.test(mimeType) || !mimeType) {
    const text = bytes.toString("utf8");
    if (!text.includes("�")) return { text };
  }
  return { text: bytes.toString("base64"), encoding: "base64" };
}

const cookiePairs = (value: string | undefined): HarHeader[] =>
  (value ?? "")
    .split(";")
    .map((p) => p.trim())
    .filter((p) => p.includes("="))
    .map((p) => ({ name: p.slice(0, p.indexOf("=")).trim(), value: p.slice(p.indexOf("=") + 1).trim() }));

function setCookie(value: string): HarHeader & { path?: string; expires?: string; httpOnly?: boolean; secure?: boolean } {
  const [pair = "", ...attrs] = value.split(";").map((s) => s.trim());
  const eq = pair.indexOf("=");
  const cookie: HarHeader & { path?: string; expires?: string; httpOnly?: boolean; secure?: boolean } = { name: pair.slice(0, Math.max(eq, 0)).trim(), value: pair.slice(eq + 1).trim() };
  for (const a of attrs) {
    const [k = "", v] = a.split("=");
    const key = k.trim().toLowerCase();
    if (key === "path" && v) cookie.path = v;
    else if (key === "expires" && v && !Number.isNaN(Date.parse(v))) cookie.expires = new Date(v).toISOString();
    else if (key === "httponly") cookie.httpOnly = true;
    else if (key === "secure") cookie.secure = true;
  }
  return cookie;
}

/** A HAR entry from raw request and response bytes. `base` supplies the scheme, host and port. */
export function rawToHarEntry(request: Buffer, response: Buffer | undefined, base: { protocol: string; host: string; port?: string }, started?: Date): HarEntry {
  const req = splitHttpMessage(request);
  const m = /^([A-Za-z]+)\s+(\S+)(?:\s+(HTTP\/[\d.]+))?$/.exec(req.start);
  if (!m) throw new ImportError(`request line "${req.start.slice(0, 60)}" is not HTTP`);
  const [, method, target, version = "HTTP/1.1"] = m;
  const defaultPort = base.protocol === "https" ? "443" : "80";
  const authority = base.port && base.port !== defaultPort ? `${base.host}:${base.port}` : base.host;
  const url = /^https?:\/\//i.test(target!) ? target! : `${base.protocol}://${authority}${target!.startsWith("/") ? target : `/${target}`}`;
  const parsed = parseUrl(url); // planImport skips an entry whose URL cannot be read
  const reqBody = decodeBody(req.headers, req.body);
  const entry: HarEntry = {
    ...(started && !Number.isNaN(started.getTime()) ? { startedDateTime: started.toISOString() } : {}),
    request: {
      method: method!.toUpperCase(),
      url,
      httpVersion: version,
      headers: req.headers,
      queryString: [...(parsed?.searchParams ?? [])].map(([name, value]) => ({ name, value })),
      cookies: cookiePairs(header(req.headers, "cookie")),
      ...(reqBody.length ? { postData: { mimeType: header(req.headers, "content-type") ?? "", ...bodyContent(header(req.headers, "content-type") ?? "", reqBody) } } : {}),
      headersSize: -1,
      bodySize: reqBody.length,
    },
  };
  if (response?.length) {
    const res = splitHttpMessage(response);
    const sm = /^(HTTP\/[\d.]+)\s+(\d{3})(?:\s+(.*))?$/.exec(res.start);
    if (sm) {
      const resBody = decodeBody(res.headers, res.body);
      const mimeType = header(res.headers, "content-type") ?? "";
      entry.response = {
        status: Number(sm[2]),
        statusText: sm[3] ?? "",
        httpVersion: sm[1]!,
        headers: res.headers,
        cookies: res.headers.filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => setCookie(h.value)),
        content: { size: resBody.length, mimeType, ...bodyContent(mimeType, resBody) },
        redirectURL: header(res.headers, "location") ?? "",
        headersSize: -1,
        bodySize: resBody.length,
      };
    }
  }
  return entry;
}

/** Burp's time format, e.g. "Sun Dec 20 16:44:58 UTC 2026". */
function burpTime(text: string | undefined): Date | undefined {
  const m = /^\w{3} (\w{3}) (\d{1,2}) (\d{2}:\d{2}:\d{2}) (\S+) (\d{4})$/.exec((text ?? "").trim());
  if (!m) return undefined;
  const d = new Date(`${m[1]} ${m[2]} ${m[5]} ${m[3]} ${m[4]}`);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** The items of a Burp Suite XML export, as HAR entries in file order. */
export function parseBurpXml(text: string): HarEntry[] {
  // xmldom reads XML 1.0; Burp writes a 1.1 declaration and an internal DTD it does not need.
  const cleaned = text.replace(/^﻿/, "").replace(/^<\?xml[^>]*\?>/, '<?xml version="1.0"?>').replace(/<!DOCTYPE[^[>]*(\[[\s\S]*?\])?\s*>/, "");
  const errors: string[] = [];
  const doc = new DOMParser({ onError: (level, message) => void (level !== "warning" && errors.push(message)) }).parseFromString(cleaned, "text/xml");
  const root = doc.documentElement;
  if (errors.length || !root || root.nodeName !== "items") throw new ImportError(`not a Burp Suite XML export${errors.length ? `: ${errors[0]}` : ": no <items> element"}`);
  const entries: HarEntry[] = [];
  const items = root.getElementsByTagName("item");
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const child = (name: string) => item.getElementsByTagName(name)[0];
    const textOf = (name: string) => child(name)?.textContent ?? undefined;
    const bytesOf = (name: string): Buffer | undefined => {
      const el = child(name);
      const value = el?.textContent;
      if (!el || !value) return undefined;
      return el.getAttribute("base64") === "true" ? Buffer.from(value, "base64") : Buffer.from(value, "latin1");
    };
    const request = bytesOf("request");
    if (!request) throw new ImportError(`Burp item ${i + 1} has no request`);
    const url = textOf("url");
    const parsed = url ? parseUrl(url) : undefined;
    const protocol = (textOf("protocol") ?? parsed?.protocol.replace(":", "") ?? "http").toLowerCase();
    const host = textOf("host") ?? parsed?.hostname ?? "";
    const port = textOf("port") ?? parsed?.port;
    entries.push(rawToHarEntry(request, bytesOf("response"), { protocol, host, ...(port ? { port } : {}) }, burpTime(textOf("time"))));
  }
  return entries;
}
