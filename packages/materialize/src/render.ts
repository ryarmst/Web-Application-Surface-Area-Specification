// A request template as text for a person: a raw HTTP request (Burp, netcat) or a
// curl command. Values the template does not know stay as its placeholders.
import type { RequestTemplate, Slot } from "./index.js";

/**
 * The URL without its fragment, which is never sent. A "#" inside a placeholder is
 * not a fragment: $response.body#/id names a value to fill in.
 */
function withoutFragment(template: RequestTemplate): string {
  const { url } = template.request;
  let masked = url;
  for (const { value } of template.slots) if (value.expression?.includes("#")) masked = masked.replaceAll(value.expression, (m) => "x".repeat(m.length));
  const at = masked.indexOf("#");
  return at < 0 ? url : url.slice(0, at);
}

/** Text for the request line or a header. A line break there would start a new header, so each run of them becomes a space (RFC 9110, 5.5). */
const headText = (text: string) => text.replace(/[\r\n\0]+/g, " ");

/** Whether a value outside the body holds a line break, which the renderers write as a space. */
export function hasBrokenLines(template: RequestTemplate): boolean {
  const { method, url, headers } = template.request;
  return [method, url, ...headers.flatMap((h) => [h.name, h.value])].some((v) => headText(v) !== v);
}

/** Splits an absolute URL without normalising it, so placeholders and unusual paths survive. */
function splitUrl(url: string): { host: string; target: string } {
  const placeholder = "${baseUrl}";
  if (url.startsWith(placeholder)) return { host: "${host}", target: url.slice(placeholder.length) || "/" };
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)(.*)$/is.exec(url);
  if (!match) return { host: "${host}", target: url || "/" };
  const rest = match[2]!;
  // User information in a base URL is not part of the Host header.
  return { host: match[1]!.replace(/^.*@/, ""), target: rest.startsWith("/") ? rest : `/${rest}` };
}

export interface RawRequestOptions {
  /** HTTP version for the request line (default HTTP/1.1). */
  httpVersion?: string;
}

/**
 * The template as a raw HTTP request with CRLF line ends. Content-Length is left
 * out: it changes when a placeholder is filled in, and Burp Repeater adds it.
 */
export function toRawRequest(template: RequestTemplate, options: RawRequestOptions = {}): string {
  const { method, headers, body } = template.request;
  const { host, target } = splitUrl(withoutFragment(template));
  const lines = [`${method} ${target} ${options.httpVersion ?? "HTTP/1.1"}`];
  if (!headers.some((h) => h.name.toLowerCase() === "host")) lines.push(`Host: ${host}`);
  for (const h of headers) lines.push(`${h.name}: ${h.value}`);
  return [...lines.map(headText), "", body?.text ?? ""].join("\r\n");
}

/** One POSIX shell word. Every character is literal inside single quotes. */
const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/** The template as a curl command for a POSIX shell. */
export function toCurl(template: RequestTemplate): string {
  const { method, body } = template.request;
  const url = headText(withoutFragment(template));
  const headers = template.request.headers.map((h) => ({ name: headText(h.name), value: headText(h.value) }));
  // --globoff: brackets and braces in the URL are literal. --path-as-is: dot segments are sent as written.
  const parts = ["curl --globoff --path-as-is"];
  parts.push(method.toUpperCase() === "HEAD" ? "--head" : `-X ${quote(method)}`);
  // curl removes a header given as "Name:"; "Name;" sends it empty.
  for (const h of headers) parts.push(`-H ${quote(h.value === "" ? `${h.name};` : `${h.name}: ${h.value}`)}`);
  // --data-raw: a leading @ is literal, not a file to read.
  if (body) parts.push(`--data-raw ${quote(body.text)}`);
  // After --url, so that a value starting with "-" is never read as an option.
  parts.push(`--url ${quote(url)}`);
  return parts.join(" \\\n  ");
}

/** The slots a person has to fill in before the request can be sent. */
export function openSlots(template: RequestTemplate): Slot[] {
  return template.slots.filter((s) => {
    if (s.origin === "child" || s.value.value !== undefined) return false;
    if (s.value.kind === "in-document") return false;
    return s.value.kind !== "missing" || s.presence === "required" || !!s.value.reason;
  });
}
