// Interaction signatures (docs/protocols.md#interaction-identity): the canonical
// key that decides whether two requests are the same Interaction.
import type { SignatureRule } from "./generated/protocols.js";
import { protocolInfo } from "./protocols.js";
import type { Discriminator, Interaction, RestRepresentation } from "./types.js";

/** A media type, as schemas/primitives/mime-type.json has it. */
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&\-^_.+]{0,126}\/[a-z0-9][a-z0-9!#$&\-^_.+]{0,126}$/;

/**
 * Lowercase type/subtype with parameters (charset, boundary…) removed. Undefined for
 * what is not one media type: a range such as image/*, or a malformed header.
 */
export function normalizeContentType(contentType: string | undefined): string | undefined {
  const base = contentType?.split(";")[0]!.trim().toLowerCase();
  return base && MEDIA_TYPE.test(base) ? base : undefined;
}

/** Path template with parameter names erased, so /users/{id} and /users/{userId} match. */
export function normalizePathTemplate(path: string): string {
  const clean = path.split("?")[0]!.replace(/\/+$/, "") || "/";
  return clean.replace(/\{[^}]*\}/g, "{}");
}

const BODYLESS_METHODS = new Set(["GET", "HEAD", "OPTIONS", "TRACE"]);

/** Whether a discriminator says what to look for. That of a draft may not yet, or may hold anything. */
export const isCompleteDiscriminator = (d: unknown): d is Discriminator => {
  const { in: place, nameOrPath, value } = (d ?? {}) as Record<string, unknown>;
  return (place === "query" || place === "header" || place === "body") && typeof nameOrPath === "string" && !!nameOrPath && typeof value === "string" && !!value;
};

/**
 * The signature rules that registry/protocols.json names: what is not a plain member value.
 * A rule gets the representation and the value of the part's `field`; undefined leaves the part out.
 */
const RULES: Record<SignatureRule, (rep: Record<string, unknown>, value: unknown) => string | undefined> = {
  uppercase: (_, value) => (value as string).toUpperCase(),
  "path-template": (_, value) => normalizePathTemplate(value as string),
  // A request has a body when a body parameter is modelled, or when a content type
  // is recorded for a method that can carry one (a draft imported before its body
  // parameters are extracted keeps the same signature once they are added).
  "rest-content-type": (r) => {
    const rep = r as unknown as RestRepresentation;
    const hasBody = (rep.parameters ?? []).some((p) => p.in === "body") || (!!rep.requestContentType && !BODYLESS_METHODS.has(rep.method.toUpperCase()));
    return hasBody ? (normalizeContentType(rep.requestContentType) ?? "") : undefined;
  },
  "http-discriminator": (rep) => (isCompleteDiscriminator(rep.discriminator) ? `${rep.discriminator.in}:${rep.discriminator.nameOrPath}=${rep.discriminator.value}` : undefined),
  "websocket-discriminator": (rep) => {
    const d = rep.discriminator as { bodyPath?: string; value?: string } | undefined;
    return d?.bodyPath && d.value ? `${d.bodyPath}=${d.value}` : undefined;
  },
  "soap-qualified-operation": (rep) => `{${rep.namespace}}${rep.operation}`,
};

/** The members an `x-` representation names as its signature, if it names any. */
const customSignature = (rep: Record<string, unknown>): string[] | undefined =>
  Array.isArray(rep.signature) && rep.signature.length && rep.signature.every((n) => typeof n === "string") ? (rep.signature as string[]) : undefined;

/**
 * The canonical signature: the protocol name, then the parts its registry entry lists.
 * A custom protocol has no entry: its signature is the members that `representation.signature`
 * names, or else the whole representation. An outbound Interaction has `outbound ` in front.
 */
export function interactionSignature(interaction: Pick<Interaction, "protocol" | "representation" | "direction">): string {
  const rep = interaction.representation as unknown as Record<string, unknown>;
  const info = protocolInfo(interaction.protocol);
  // A request the Application sends is never the same Interaction as one it receives. Inbound has no prefix.
  const prefix = interaction.direction === "outbound" ? "outbound " : "";
  if (!info) {
    const names = customSignature(rep);
    return `${prefix}${interaction.protocol} ${canonicalJson(names ? Object.fromEntries(names.map((n) => [n, rep[n]])) : rep)}`;
  }
  const parts: unknown[] = [`${prefix}${info.name}`];
  for (const part of info.signature) {
    const value = part.firstOf ? part.firstOf.map((f) => rep[f]).find((v) => v !== undefined && v !== null) : part.field ? rep[part.field] : undefined;
    const text = part.rule ? RULES[part.rule](rep, value) : (value ?? "");
    if (text !== undefined) parts.push(text);
  }
  return parts.join(" ");
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

// ----- path-template inference (used by importers) -----

export interface InferredSegment {
  /** Parameter name for a variable segment, e.g. userId. */
  name: string;
  kind: "integer" | "uuid" | "ulid" | "hex" | "token" | "email" | "word";
  value: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/i;
const HEX = /^[0-9a-f]{16,}$/i;
const INTEGER = /^\d+$/;
const EMAIL = /^[^@/\s]+@[^@/\s]+\.[^@/\s]+$/;

/** decodeURIComponent that keeps malformed escapes (e.g. %ZZ, a bare %) as they are. */
export function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment.replace(/%[0-9A-Fa-f]{2}/g, (m) => {
      try {
        return decodeURIComponent(m);
      } catch {
        return m;
      }
    });
  }
}

function segmentKind(segment: string): InferredSegment["kind"] | undefined {
  const s = safeDecode(segment);
  if (INTEGER.test(s)) return "integer";
  if (UUID.test(s)) return "uuid";
  if (ULID_RE.test(s)) return "ulid";
  if (HEX.test(s)) return "hex";
  if (EMAIL.test(s)) return "email";
  // High-entropy mixed tokens: long, mixes letters and digits, no word-like structure.
  if (s.length >= 20 && /[0-9]/.test(s) && /[A-Za-z]/.test(s) && !/[-_.]{2,}/.test(s)) return "token";
  // Short ids that join a prefix and digits with a separator, e.g. usr_1001 or ord-42, or a
  // prefix and six or more letters and digits with at least one digit, e.g. ord_7c1f00a1 or
  // cus_9fA2b3c. Without a separator (v10, sha256, base64, oauth20) the segment is a word, not an id.
  if (/^[A-Za-z]{1,6}[_-]\d{2,}$/.test(s)) return "token";
  if (/^[A-Za-z]{1,6}[_-](?=[A-Za-z]*\d)[A-Za-z0-9]{6,}$/.test(s)) return "token";
  return undefined;
}

function singular(word: string): string {
  if (/ies$/i.test(word)) return word.slice(0, -3) + "y";
  if (/(ss|us)$/i.test(word)) return word;
  if (/s$/i.test(word)) return word.slice(0, -1);
  return word;
}

function camel(word: string): string {
  return word.replace(/[-_.]+([a-z0-9])/gi, (_, c: string) => c.toUpperCase()).replace(/^[A-Z]/, (c) => c.toLowerCase());
}

/**
 * Infer a path template from a concrete path: /users/123/orders/9f3c… ->
 * /users/{userId}/orders/{orderId}. Names come from the preceding segment.
 * `words` are the indexes of segments that are values although they look like words.
 */
export function inferPathTemplate(path: string, words: Iterable<number> = []): { template: string; parameters: InferredSegment[] } {
  const segments = path.split("?")[0]!.split("/");
  const parameters: InferredSegment[] = [];
  const used = new Set<string>();
  const values = new Set(words);
  const kindAt = (i: number) => segmentKind(segments[i]!) ?? (values.has(i) ? "word" : undefined);
  const out = segments.map((seg, i) => {
    if (!seg) return seg;
    const kind = kindAt(i);
    if (!kind) return seg;
    const prev = segments[i - 1];
    let base = prev && !kindAt(i - 1) ? `${camel(singular(prev))}Id` : "id";
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base}${n}`;
    used.add(name);
    parameters.push({ name, kind, value: safeDecode(seg) });
    return `{${name}}`;
  });
  return { template: out.join("/") || "/", parameters };
}
