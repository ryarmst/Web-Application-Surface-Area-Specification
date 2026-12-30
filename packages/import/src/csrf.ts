// Anti-CSRF tokens that pages hand out in a hidden field or a meta element, found by their values:
// a page holds one, and a later request sends it back.
import { multipartParts, type AuthScheme, type HarEntry } from "@wasms/core";

type CompanionToken = NonNullable<AuthScheme["companionTokens"]>[number];
type Place = CompanionToken["sendAs"];

const TOKEN_NAME = /^(authenticity_token|_token|[\w-]*[xc]srf[\w-]*|(__)?RequestVerificationToken)$/i;
const SAFE = /^(GET|HEAD|OPTIONS|TRACE)$/;

const attribute = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
  return (m?.[1] ?? m?.[2] ?? m?.[3])
    ?.replace(/&#(\d{1,6});/g, (_, n: string) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]{1,5});/gi, (_, n: string) => String.fromCharCode(Number.parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
};
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The tokens in a page, by value, each with a regex that finds it again. */
function issued(html: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [tag, kind] of html.matchAll(/<(meta|input)\b[^>]{0,4000}>/gi)) {
    const name = attribute(tag, "name");
    const meta = kind!.toLowerCase() === "meta";
    const value = attribute(tag, meta ? "content" : "value");
    if (!name || !value || value.length < 8 || !TOKEN_NAME.test(name)) continue;
    // As the page writes them, since the pattern tells capitals apart.
    const [n0, v0] = [/\s(name)\s*=/i.exec(tag)!, (meta ? /\s(content)\s*=/i : /\s(value)\s*=/i).exec(tag)!];
    const n = `${n0[1]}\\s*=\\s*["']?${escapeRegex(name)}(?=["'\\s/>])`;
    const v = `${v0[1]}\\s*=\\s*["']?([^"'\\s>]+)`;
    out.set(value, n0.index < v0.index ? `${n}[^>]*?\\s${v}` : `${v}["']?[^>]*?\\s${n}`);
  }
  return out;
}

/** Where a request sends what looks like a token. */
function sent(entry: HarEntry): Array<{ place: Place; value: string }> {
  const out: Array<{ place: Place; value: string }> = [];
  const take = (location: Place["location"], name: string, value: unknown) => {
    if (typeof value === "string" && value && TOKEN_NAME.test(name)) out.push({ place: { location, name }, value });
  };
  for (const h of entry.request.headers ?? []) if (h.name.toLowerCase() !== "cookie") take("header", h.name, h.value);
  const text = entry.request.postData?.text ?? "";
  const type = entry.request.postData?.mimeType || entry.request.headers?.find((h) => h.name.toLowerCase() === "content-type")?.value || "";
  if (/x-www-form-urlencoded/i.test(type)) for (const [n, v] of new URLSearchParams(text)) take("body", n, v);
  else if (/multipart\/form-data/i.test(type)) {
    // The header has the boundary when postData leaves it out.
    const full = /boundary=/i.test(type) ? type : (entry.request.headers?.find((h) => h.name.toLowerCase() === "content-type")?.value ?? type);
    for (const part of multipartParts({ method: entry.request.method, url: entry.request.url, headers: [{ name: "Content-Type", value: full }], body: text }) ?? []) if (part.filename === undefined) take("body", part.name, part.value);
  }
  else if (/json/i.test(type)) {
    try {
      const body = JSON.parse(text) as unknown;
      if (body && typeof body === "object" && !Array.isArray(body)) for (const [n, v] of Object.entries(body)) take("body", n, v);
    } catch {
      /* not JSON after all */
    }
  }
  return out;
}

/** The token that pages issue and accepted requests send back. `entries` are in time order. */
export function pageToken(entries: Array<{ raw: HarEntry; text: () => string | undefined; html: boolean }>): CompanionToken | undefined {
  const known = new Map<string, string>();
  const sources = new Map<string, number>();
  const places = new Map<string, { place: Place; alone: number; count: number }>();
  for (const { raw, text, html } of entries) {
    const status = raw.response?.status ?? 0;
    if (!SAFE.test(raw.request.method.toUpperCase()) && status > 0 && status < 400) {
      // A request that sends the token twice does not show which of the two was needed.
      const found = sent(raw).filter((s) => known.has(s.value));
      for (const { place, value } of found) {
        const regex = known.get(value)!;
        sources.set(regex, (sources.get(regex) ?? 0) + 1);
        const key = `${place.location} ${place.name.toLowerCase()}`;
        const seen = places.get(key) ?? places.set(key, { place, alone: 0, count: 0 }).get(key)!;
        seen.count++;
        if (found.length === 1) seen.alone++;
      }
    }
    if (html) for (const [value, regex] of issued(text() ?? "")) known.set(value, regex);
  }
  if (!places.size) return undefined;
  const [main, ...others] = [...places.values()].sort((a, b) => b.alone - a.alone || b.count - a.count);
  const also = others.filter((o) => o.alone).map((o) => o.place);
  const [regex] = [...sources].sort((a, b) => b[1] - a[1])[0]!;
  return { name: main!.place.name, purpose: "csrf", issuedIn: { location: "body", regex }, sendAs: main!.place, ...(also.length ? { alsoAcceptedAs: also } : {}), appliesTo: "state-changing" };
}
