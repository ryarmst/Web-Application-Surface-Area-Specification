// WebSocket messages in a HAR file. HAR 1.2 has no place for them; Chrome's developer tools and
// wasms-constructor write them as `_webSocketMessages` beside the request that opened the connection.
import { canonicalJson, inferPathTemplate, inferShape, matchPathTemplate, normalizePathTemplate, type Criterion, type Disposition, type HarEntry, type Input, type Interaction, type JsonValue, type Shape, type WebsocketRepresentation } from "@wasms/core";
import { fromTraffic } from "./combine.js";
import { withoutSecrets } from "./operations.js";
import { mergeShapes, shapeOfValue } from "./shapes.js";

export type Direction = "client-to-server" | "server-to-client";
type Parameter = NonNullable<WebsocketRepresentation["parameters"]>[number];

interface HarMessage {
  type?: unknown;
  opcode?: unknown;
  data?: unknown;
  /** The whole size, where the recorder kept only the beginning. */
  size?: unknown;
}

/** One message, or one kind of message when several are alike. */
export interface MessageKind {
  direction: Direction;
  messageName: string;
  contentType?: string;
  discriminator?: { bodyPath: string; value: string };
  /** The bodies of the JSON messages of this kind. */
  bodies: JsonValue[];
  /** What came back, by disposition. For a message of the server only `allowed`. */
  results: Map<Disposition, { body?: JsonValue; reply?: JsonValue; replies: JsonValue[]; signature?: Criterion[] }>;
}

export const isSocket = (entry: HarEntry): boolean => /^wss?:/i.test(entry.request.url) || (entry as { _resourceType?: unknown })._resourceType === "websocket";

const messagesOf = (entry: HarEntry): HarMessage[] => {
  const list = (entry as { _webSocketMessages?: unknown })._webSocketMessages;
  return Array.isArray(list) ? list.filter((m): m is HarMessage => !!m && typeof m === "object") : [];
};
export const hasMessages = (entry: HarEntry): boolean => messagesOf(entry).length > 0;

const KEPT = 256 * 1024;

/** The entry as evidence, with at most 256 KB of messages. */
export function boundMessages(entry: HarEntry): HarEntry {
  const messages = messagesOf(entry);
  let left = KEPT;
  const kept = messages.filter((m) => (left -= typeof m.data === "string" ? m.data.length : 0) >= 0);
  return kept.length === messages.length ? entry : { ...entry, _webSocketMessages: kept, _webSocketMessagesOmitted: messages.length - kept.length };
}

/** Members that say what kind a message is, the usual ones first. */
const TYPE_MEMBERS = ["type", "event", "action", "op", "command", "cmd", "kind", "messageType", "method"];
const MAX_KINDS = 40;

const object = (v: unknown): v is Record<string, JsonValue> => !!v && typeof v === "object" && !Array.isArray(v);
const typeMember = (v: JsonValue | undefined): string | undefined => (object(v) ? TYPE_MEMBERS.find((k) => typeof v[k] === "string" && v[k] !== "" && (v[k] as string).length <= 80) : undefined);

function parse(m: HarMessage): { body?: JsonValue; form: "json" | "text" | "binary" } | undefined {
  if (typeof m.data !== "string") return undefined;
  if (m.opcode === 2) return { form: "binary" };
  // Pings, pongs and closes, which some tools list as well.
  if (typeof m.opcode === "number" && m.opcode !== 1 && m.opcode !== 0) return undefined;
  try {
    const body = JSON.parse(m.data) as JsonValue;
    if (body && typeof body === "object") return { body, form: "json" };
  } catch {
    // The beginning of a longer message does not say what it is.
    if (typeof m.size === "number" && m.size > m.data.length) return undefined;
  }
  return { form: "text" };
}

/** What an answer says about the message before it. Only the application knows for certain. */
function resultOf(reply: JsonValue): { disposition: Disposition; signature?: Criterion[] } {
  if (!object(reply)) return { disposition: "allowed" };
  const key = typeMember(reply);
  const type = key ? (reply[key] as string) : "";
  // `authError`, `auth_error` and `login.failed`, and not `invalidate` or `failover`.
  const named = /(errors?|errored|denied|forbidden|unauthori[sz]ed|reject(s|ed|ion)?|invalid|fail(s|ed|ure)?(?![\W_]*over))(?![a-z])/i.test(type.replace(/([a-z])(?=[A-Z])/g, "$1 "));
  const flagged = !!reply.error || !!reply.errors || reply.ok === false || reply.success === false;
  if (!named && !flagged) return { disposition: "allowed" };
  // A number is a code only where the member says so, and never within an id or a longer number.
  const text = JSON.stringify(reply, (key, v: unknown) => (/(^|_)id$|Id$|ID$/.test(key) || (typeof v === "number" && !/code|status|error/i.test(key)) ? undefined : v));
  const disposition: Disposition = /forbidden|denied|not.?allowed|unauthori[sz]ed|permission|\b403\b/i.test(text) ? "denied" : /not.?found|\b404\b/i.test(text) ? "not-found" : /invalid(?!at)|required|malformed|\b4(00|22)\b/i.test(text) ? "invalid" : "error";
  const condition = named ? `$.${key} == ${JSON.stringify(type)}` : reply.error ? "$.error" : reply.errors ? "$.errors" : `$.${reply.ok === false ? "ok" : "success"} == false`;
  return { disposition, signature: [{ context: "$response.body", type: "jsonpath", condition }] };
}

/** The kinds of messages that a connection carried, in the order in which they came. */
export function messageKinds(entry: HarEntry): MessageKind[] {
  const messages = messagesOf(entry).flatMap((m) => {
    const parsed = parse(m);
    return parsed ? [{ direction: (m.type === "send" ? "client-to-server" : "server-to-client") as Direction, ...parsed }] : [];
  });
  // A member with a different value in each message is no type.
  const values = new Map<string, Set<string>>();
  for (const m of messages) {
    const key = typeMember(m.body);
    if (key) (values.get(`${m.direction} ${key}`) ?? values.set(`${m.direction} ${key}`, new Set()).get(`${m.direction} ${key}`)!).add((m.body as Record<string, string>)[key]!);
  }
  const kinds = new Map<string, MessageKind>();
  for (const [n, m] of messages.entries()) {
    let key = typeMember(m.body);
    if (key && values.get(`${m.direction} ${key}`)!.size > MAX_KINDS) key = undefined;
    const value = key ? (m.body as Record<string, string>)[key]! : undefined;
    const messageName = value ?? (m.form === "json" ? "message" : m.form);
    const id = JSON.stringify([m.direction, key ?? m.form, messageName]);
    const kind =
      kinds.get(id) ??
      kinds
        .set(id, {
          direction: m.direction,
          messageName,
          ...(m.form === "json" ? { contentType: "application/json" } : m.form === "text" ? { contentType: "text/plain" } : {}),
          ...(key ? { discriminator: { bodyPath: `/${key}`, value: value! } } : {}),
          bodies: [],
          results: new Map(),
        })
        .get(id)!;
    if (m.body !== undefined) kind.bodies.push(m.body);
    if (m.direction === "server-to-client") {
      const result = kind.results.get("allowed") ?? kind.results.set("allowed", { replies: [] }).get("allowed")!;
      if (m.body !== undefined) result.replies.push(m.body);
      continue;
    }
    const next = messages[n + 1];
    const answered = next?.direction === "server-to-client";
    const { disposition, signature } = !answered ? { disposition: "other" as const, signature: undefined } : next.body === undefined ? { disposition: "allowed" as const, signature: undefined } : resultOf(next.body);
    const result = kind.results.get(disposition) ?? kind.results.set(disposition, { ...(m.body !== undefined ? { body: m.body } : {}), replies: [], ...(signature ? { signature } : {}) }).get(disposition)!;
    if (answered && next.body !== undefined) result.replies.push(next.body);
  }
  return [...kinds.values()];
}

const pointer = (key: string) => `/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;

/** The members of the bodies, without the one that names the kind. */
export function messageParameters(kind: MessageKind): Parameter[] {
  const out = new Map<string, Parameter>();
  const objects = kind.bodies.filter(object);
  for (const body of objects) {
    for (const [key, v] of Object.entries(body)) {
      if (pointer(key) === kind.discriminator?.bodyPath) continue;
      const have = out.get(key);
      if (have) have.shape = mergeShapes(have.shape!, shapeOfValue(v));
      else out.set(key, { name: key, bodyPath: pointer(key), shape: shapeOfValue(v) } as Parameter);
    }
  }
  for (const [key, p] of out) if (objects.some((b) => !(key in b))) p.presence = "optional";
  return [...out.values()];
}

/** What the model needs for a new Interaction. The path has parameters for the ids in it. */
export function socketRepresentation(kind: MessageKind, path: string, words: number[], subprotocol: string | undefined): WebsocketRepresentation {
  const { template, parameters } = inferPathTemplate(path, words);
  const own = messageParameters(kind);
  const inPath = parameters.map((p) => ({ name: own.some((q) => q.name === p.name) ? `${p.name}InPath` : p.name, from: p.name, value: p.value }));
  const all: Parameter[] = [...inPath.map((p) => ({ name: p.name, presence: "required", shape: inferShape(p.value) }) as Parameter), ...own];
  return {
    path: inPath.reduce((t, p) => t.replace(`{${p.from}}`, `{${p.name}}`), template),
    direction: kind.direction,
    messageName: kind.messageName,
    ...(subprotocol ? { subprotocol } : {}),
    ...(kind.contentType ? { contentType: kind.contentType } : {}),
    ...(kind.discriminator ? { discriminator: kind.discriminator } : {}),
    ...(all.length ? { parameters: all } : {}),
  };
}

/** Whether a model already has this kind of message. One that somebody wrote may name it otherwise and tell it by the same member. */
export function isKind(interaction: Interaction, kind: MessageKind, path: string): boolean {
  if (interaction.protocol !== "websocket") return false;
  const rep = interaction.representation as WebsocketRepresentation;
  if (rep.direction !== kind.direction && rep.direction !== "bidirectional") return false;
  if (normalizePathTemplate(rep.path) !== normalizePathTemplate(path) && !matchPathTemplate(rep.path, path)) return false;
  if (rep.discriminator && kind.discriminator) return canonicalJson(rep.discriminator) === canonicalJson(kind.discriminator);
  // `{"type": "message"}` is not the same as a message without a type. Somebody who wrote the Interaction may have left the member out.
  if (rep.discriminator || (kind.discriminator && fromTraffic(interaction))) return false;
  return rep.messageName === kind.messageName;
}

/** Adds what these messages show. Shapes grow only in an Interaction that is still as an import made it. */
export function mergeMessages(interaction: Interaction, kind: MessageKind, own: boolean): void {
  const rep = interaction.representation as WebsocketRepresentation;
  const list = rep.parameters ?? [];
  const seen = messageParameters(kind);
  for (const p of seen) {
    const have = list.find((q) => q.bodyPath === p.bodyPath);
    if (!have) {
      // The path may have a parameter of that name.
      let name = p.name;
      for (let n = 1; list.some((q) => q.name === name); n++) name = `${p.name}InMessage${n > 1 ? n : ""}`;
      list.push({ ...p, name, presence: "optional" });
    }
    else if (own && have.shape && p.shape) {
      have.shape = mergeShapes(have.shape, p.shape);
      if (p.presence === "optional") have.presence ??= "optional";
    }
  }
  if (own) for (const q of list) if (q.bodyPath && !seen.some((p) => p.bodyPath === q.bodyPath)) q.presence ??= "optional";
  if (list.length) rep.parameters = list;
}

/** The values of one message, by parameter. Values under names that sound like a secret stay out. */
export function messageInputs(interaction: Interaction, path: string, body: JsonValue | undefined, secret: RegExp): Input[] {
  const rep = interaction.representation as WebsocketRepresentation;
  const inPath = matchPathTemplate(rep.path, path)?.values ?? {};
  return (rep.parameters ?? []).flatMap((p): Input[] => {
    if (secret.test(p.name)) return [];
    if (!p.bodyPath) return inPath[p.name] !== undefined ? [{ parameter: p.name, literal: inPath[p.name]! }] : [];
    const key = p.bodyPath.slice(1).replace(/~1/g, "/").replace(/~0/g, "~");
    if (!object(body) || !(key in body)) return [];
    const value = body[key]!;
    if (typeof value === "string" && /\beyJ[A-Za-z0-9_-]{8,}\./.test(value)) return [];
    return [{ parameter: p.name, literal: withoutSecrets(value, secret) }];
  });
}

export const shapeOfAll = (values: JsonValue[]): Shape | undefined => (values.length ? values.map(shapeOfValue).reduce(mergeShapes) : undefined);
