import { parseUrl } from "../model/edit";
import type { HarEntry, HarHeader } from "@wasms/core";

export interface ParsedRequest {
  method: string;
  url: string;
  httpVersion: string;
  headers: HarHeader[];
  body?: string;
}

export interface ParsedResponse {
  status: number;
  statusText: string;
  httpVersion: string;
  headers: HarHeader[];
  body?: string;
}

export class CaptureError extends Error {}

/** Base64 of a string's UTF-8 bytes (btoa alone throws on characters outside Latin-1, as curl -u accepts). */
const base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

const header = (headers: HarHeader[], name: string) => headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;

/** Splits raw HTTP into a start line, headers and body. Accepts CRLF or LF line ends. */
function splitMessage(text: string): { start: string; headers: HarHeader[]; body?: string } {
  const normalised = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/^\s*\n/, "");
  const end = normalised.indexOf("\n\n");
  const head = end < 0 ? normalised : normalised.slice(0, end);
  const body = end < 0 ? undefined : normalised.slice(end + 2);
  const [start = "", ...lines] = head.split("\n");
  const headers: HarHeader[] = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line) && headers.length) {
      // Obsolete line folding (RFC 9112 5.2): continue the previous value.
      headers.at(-1)!.value += ` ${line.trim()}`;
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    headers.push({ name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() });
  }
  return { start: start.trim(), headers, body: body && body.length ? body.replace(/\n$/, "") : undefined };
}

/**
 * A request pasted from Burp, Caido or the browser's developer tools: raw HTTP
 * (`GET /path HTTP/1.1` and headers) or a cURL command. `baseUrl` supplies the
 * scheme when the request names only a Host.
 */
export function parseRequest(text: string, baseUrl?: string): ParsedRequest {
  const trimmed = text.trim();
  if (!trimmed) throw new CaptureError("Paste a request first.");
  if (/^curl(\.exe)?\s/i.test(trimmed)) return parseCurl(trimmed);
  const { start, headers, body } = splitMessage(trimmed);
  const m = /^([A-Za-z]+)\s+(\S+)(?:\s+(HTTP\/[\d.]+))?$/.exec(start);
  if (!m) throw new CaptureError(`The first line should look like "GET /path HTTP/1.1", not "${start.slice(0, 60)}".`);
  const [, method, target, version = "HTTP/1.1"] = m;
  let url: string;
  if (/^https?:\/\//i.test(target!)) url = target!;
  else {
    const host = header(headers, "host") ?? header(headers, ":authority");
    if (!host) throw new CaptureError("The request has no Host header, so its URL is unknown.");
    const base = baseUrl ? parseUrl(baseUrl) : undefined;
    const scheme = base && base.host === host ? base.protocol.replace(":", "") : "https";
    url = `${scheme}://${host}${target!.startsWith("/") ? target : `/${target}`}`;
  }
  // Everything after parsing reads the URL with new URL(), which throws on an invalid one.
  if (!parseUrl(url)) throw new CaptureError(`"${url.slice(0, 80)}" is not a valid URL. Check the Host header and the request line.`);
  return { method: method!.toUpperCase(), url, httpVersion: version, headers: headers.filter((h) => !h.name.startsWith(":")), body };
}

/** A raw HTTP response: status line, headers and body. */
export function parseResponse(text: string): ParsedResponse {
  const { start, headers, body } = splitMessage(text.trim());
  const m = /^(HTTP\/[\d.]+)\s+(\d{3})(?:\s+(.*))?$/.exec(start);
  if (!m) throw new CaptureError(`The response should start with a status line such as "HTTP/1.1 200 OK", not "${start.slice(0, 60)}".`);
  return { httpVersion: m[1]!, status: Number(m[2]), statusText: m[3] ?? "", headers, body };
}

/** Splits a shell command into words: quotes, backslash escapes, line continuations and $'…' strings. */
export function shellWords(command: string): string[] {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  const src = command.replace(/\\\r?\n/g, " ").replace(/\^\r?\n/g, " ");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      if (inWord) words.push(word);
      word = "";
      inWord = false;
    } else if (ch === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) throw new CaptureError("Unterminated ' quote in the cURL command.");
      word += src.slice(i + 1, end);
      i = end;
      inWord = true;
    } else if (ch === "$" && src[i + 1] === "'") {
      let j = i + 2;
      for (; j < src.length && src[j] !== "'"; j++) {
        if (src[j] === "\\") {
          const next = src[++j];
          const map: Record<string, string> = { n: "\n", r: "\r", t: "\t", "\\": "\\", "'": "'", '"': '"' };
          if (next === "x") {
            word += String.fromCharCode(parseInt(src.slice(j + 1, j + 3), 16));
            j += 2;
          } else word += map[next ?? ""] ?? next ?? "";
        } else word += src[j];
      }
      i = j;
      inWord = true;
    } else if (ch === '"') {
      let j = i + 1;
      for (; j < src.length && src[j] !== '"'; j++) {
        if (src[j] === "\\" && /["\\$`]/.test(src[j + 1] ?? "")) j++;
        word += src[j];
      }
      if (j >= src.length) throw new CaptureError('Unterminated " quote in the cURL command.');
      i = j;
      inWord = true;
    } else if (ch === "\\") {
      word += src[++i] ?? "";
      inWord = true;
    } else {
      word += ch;
      inWord = true;
    }
  }
  if (inWord) words.push(word);
  return words;
}

const IGNORED = new Set(["-k", "--insecure", "-s", "--silent", "-S", "--show-error", "-L", "--location", "-i", "--include", "-v", "--verbose", "--compressed", "--http1.1", "--http2", "--http2-prior-knowledge", "-g", "--globoff", "-f", "--fail", "--path-as-is"]);
const WITH_VALUE_IGNORED = new Set(["-o", "--output", "-m", "--max-time", "--connect-timeout", "-x", "--proxy", "-w", "--write-out", "--retry", "--resolve", "--cacert", "--cert", "--key"]);

/** A cURL command, as "Copy as cURL" in browsers and Burp writes it. */
export function parseCurl(command: string): ParsedRequest {
  const words = shellWords(command);
  if (!/^curl(\.exe)?$/i.test(words[0] ?? "")) throw new CaptureError("This is not a cURL command.");
  let method: string | undefined;
  let url: string | undefined;
  const headers: HarHeader[] = [];
  const data: string[] = [];
  let getData = false;
  let head = false;
  for (let i = 1; i < words.length; i++) {
    let w = words[i]!;
    let inline: string | undefined;
    if (w.startsWith("--") && w.includes("=")) {
      inline = w.slice(w.indexOf("=") + 1);
      w = w.slice(0, w.indexOf("="));
    }
    const value = () => inline ?? words[++i] ?? "";
    if (w === "-X" || w === "--request") method = value().toUpperCase();
    else if (w.startsWith("-X") && w.length > 2) method = w.slice(2).toUpperCase();
    else if (w === "-H" || w === "--header") {
      const h = value();
      const colon = h.indexOf(":");
      if (colon > 0) headers.push({ name: h.slice(0, colon).trim(), value: h.slice(colon + 1).trim() });
      // "Name;" is how curl is told to send an empty header.
      else if (/^[^\s;]+;$/.test(h)) headers.push({ name: h.slice(0, -1), value: "" });
    } else if (["-d", "--data", "--data-raw", "--data-binary", "--data-ascii", "--data-urlencode", "--json"].includes(w)) {
      const d = value();
      data.push(w === "--data-urlencode" && d.includes("=") ? `${d.slice(0, d.indexOf("=") + 1)}${encodeURIComponent(d.slice(d.indexOf("=") + 1))}` : d);
      if (w === "--json") {
        if (!headers.some((h) => h.name.toLowerCase() === "content-type")) headers.push({ name: "Content-Type", value: "application/json" });
        if (!headers.some((h) => h.name.toLowerCase() === "accept")) headers.push({ name: "Accept", value: "application/json" });
      }
    } else if (w === "-b" || w === "--cookie") headers.push({ name: "Cookie", value: value() });
    else if (w === "-u" || w === "--user") headers.push({ name: "Authorization", value: `Basic ${base64(value())}` });
    else if (w === "-A" || w === "--user-agent") headers.push({ name: "User-Agent", value: value() });
    else if (w === "-e" || w === "--referer") headers.push({ name: "Referer", value: value() });
    else if (w === "--url") url = value();
    else if (w === "-G" || w === "--get") getData = true;
    else if (w === "-I" || w === "--head") head = true;
    else if (IGNORED.has(w)) continue;
    else if (WITH_VALUE_IGNORED.has(w)) value();
    else if (!w.startsWith("-")) url ??= w;
  }
  if (!url) throw new CaptureError("The cURL command has no URL.");
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  let body = data.length ? data.join("&") : undefined;
  if (getData && body) {
    url += (url.includes("?") ? "&" : "?") + body;
    body = undefined;
  }
  if (body && !headers.some((h) => h.name.toLowerCase() === "content-type")) headers.push({ name: "Content-Type", value: "application/x-www-form-urlencoded" });
  const parsedUrl = parseUrl(url);
  if (!parsedUrl) throw new CaptureError(`"${url.slice(0, 80)}" is not a valid URL.`);
  const host = parsedUrl.host;
  if (!headers.some((h) => h.name.toLowerCase() === "host")) headers.unshift({ name: "Host", value: host });
  return { method: method ?? (head ? "HEAD" : body ? "POST" : "GET"), url, httpVersion: "HTTP/1.1", headers, body };
}

const cookiesOf = (value: string | undefined): HarHeader[] =>
  (value ?? "")
    .split(";")
    .map((p) => p.trim())
    .filter((p) => p.includes("="))
    .map((p) => ({ name: p.slice(0, p.indexOf("=")), value: p.slice(p.indexOf("=") + 1) }));

/** A HAR entry for a captured request and, when given, its response. */
export function toHarEntry(request: ParsedRequest, response?: ParsedResponse, started = new Date()): HarEntry {
  const url = new URL(request.url);
  const entry: HarEntry = {
    startedDateTime: started.toISOString(),
    request: {
      method: request.method,
      url: request.url,
      httpVersion: request.httpVersion,
      headers: request.headers,
      queryString: [...url.searchParams].map(([name, value]) => ({ name, value })),
      cookies: cookiesOf(header(request.headers, "cookie")),
      ...(request.body !== undefined ? { postData: { mimeType: header(request.headers, "content-type") ?? "", text: request.body } } : {}),
    },
  };
  if (response) {
    entry.response = {
      status: response.status,
      statusText: response.statusText,
      httpVersion: response.httpVersion,
      headers: response.headers,
      cookies: response.headers.filter((h) => h.name.toLowerCase() === "set-cookie").flatMap((h) => cookiesOf(h.value).slice(0, 1)),
      content: { size: new TextEncoder().encode(response.body ?? "").length, mimeType: header(response.headers, "content-type") ?? "", text: response.body ?? "" },
    };
  }
  return entry;
}

/** A response-only entry, for testing Criteria against a pasted response. */
export function responseEntry(response: ParsedResponse): HarEntry {
  return toHarEntry({ method: "GET", url: "https://pasted.invalid/", httpVersion: response.httpVersion, headers: [] }, response);
}
