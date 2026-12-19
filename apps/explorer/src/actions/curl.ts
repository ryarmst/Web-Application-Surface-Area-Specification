import type { RawHttpRequest } from "@wasms/rest-transformer";

/** POSIX shell single-quoting. */
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * A cURL command for a derived request. Headers curl sets itself (Host,
 * Content-Length) are left out. URLs with unresolved `{placeholders}` or
 * brackets get `-g`, so curl does not read them as URL globs.
 */
export function toCurl(request: Pick<RawHttpRequest, "method" | "url" | "headers" | "body">): string {
  const parts = ["curl", ...(/[[\]{}]/.test(request.url) ? ["-g"] : []), "-X", request.method, q(request.url)];
  for (const h of request.headers) {
    const name = h.name.toLowerCase();
    if (name === "host" || name === "content-length") continue;
    parts.push("-H", q(`${h.name}: ${h.value}`));
  }
  if (request.body !== undefined && request.body !== "") parts.push("--data-raw", q(request.body));
  return parts.join(" ");
}
