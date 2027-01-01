// Formatting shared by the tools. Answers are plain text, as short as they can be
// while still naming every object by its id.
import { randomBytes } from "node:crypto";
import { OBJECT_TYPES, interactionSummary, nameOf, operationPhrase, type AuthScheme, type Context, type Control, type Engagement, type Entity, type Finding, type Graph, type Interaction, type Interface, type ObjectType, type Principal, type Provenance, type Role, type Shape, type State, type TargetScope, type Technology, type WasmsDocument, type Workflow } from "@wasms/core";

/** The longest answer a tool gives, in characters. */
export const MAX_ANSWER = 40_000;

/** Text on one line: names come from captured traffic and may hold anything. */
export function oneLine(text: string, max = 160): string {
  const flat = text.replace(/[\s\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export const count = (n: number, noun: string, plural = `${noun}s`) => `${n} ${n === 1 ? noun : plural}`;

/** `Name (id)`. */
export function label(graph: Graph, id: string): string {
  return graph.has(id) ? `${oneLine(nameOf(graph, id))} (${id})` : `${id} (missing)`;
}

export const json = (value: unknown) => JSON.stringify(value, null, 1);

/** Cuts an answer that is too long and says how to get less. */
export function capped(text: string, hint: string): string {
  return text.length <= MAX_ANSWER ? text : `${text.slice(0, MAX_ANSWER)}\n… cut at ${MAX_ANSWER} of ${text.length} characters. ${hint}`;
}

/**
 * Text recorded from the application, between markers it cannot forge: the
 * marker is random, so a response body cannot close it and speak as the server.
 */
export function captured(what: string, text: string): string {
  const mark = randomBytes(6).toString("hex");
  return `<captured-${mark} what="${what}">\n${text}\n</captured-${mark}>`;
}

export function verification(p: Provenance | undefined): string {
  if (!p) return "";
  return p.verified ? "verified" : `unverified (${p.origin})`;
}

export function originOf(graph: Graph, iface: Interface | undefined): string | undefined {
  const scope = iface ? graph.targetScopeOf(iface) : undefined;
  return scope?.baseUrl ?? scope?.hostname;
}

/** An Interaction's path under its Target Scope's base path, as a request line would show it. */
export function fullPath(graph: Graph, interaction: Interaction): string | undefined {
  const path = (interaction.representation as { path?: string }).path;
  if (!path) return undefined;
  const iface = graph.interfaceOf(interaction);
  const base = iface ? graph.targetScopeOf(iface)?.baseUrl : undefined;
  const prefix = base ? /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^?#]*)/i.exec(base)?.[1]?.replace(/\/+$/, "") : "";
  return `${prefix ?? ""}${path.startsWith("/") ? path : `/${path}`}`;
}

const names = (graph: Graph, ids: string[] | undefined) => (ids ?? []).map((id) => oneLine(nameOf(graph, id), 60)).join(", ");

/** What an object is, in a few words, for lists. */
export function summary(graph: Graph, id: string, type: ObjectType): string {
  if (type === "observation") {
    const { observation: o, interaction } = graph.observation(id)!;
    return [`on ${oneLine(interaction.name, 80)}`, `as ${oneLine(nameOf(graph, o.stateRef), 60)}`, o.disposition ?? "no disposition", o.response?.status, verification(o.provenance ?? interaction.provenance)].filter(Boolean).join(" | ");
  }
  const doc = graph.get(id) as WasmsDocument;
  const parts: Array<string | number | undefined | false> = [];
  switch (type) {
    case "interaction": {
      const i = doc as Interaction;
      parts.push(`${i.protocol} ${oneLine(interactionSummary(i))}`, originOf(graph, graph.interfaceOf(i)), operationPhrase(graph, i) && oneLine(operationPhrase(graph, i)!, 80), i.safety, count(i.observations?.length ?? 0, "observation"));
      break;
    }
    case "interface":
      parts.push((doc as Interface).protocol, originOf(graph, doc as Interface), count(graph.interactionsOf(id).length, "interaction"));
      break;
    case "targetScope":
      parts.push((doc as TargetScope).baseUrl ?? (doc as TargetScope).urlRegex);
      break;
    case "state": {
      const s = doc as State;
      parts.push(s.principalRef ? `as ${names(graph, [s.principalRef])}` : "no principal", !!s.roleRefs?.length && `roles ${names(graph, s.roleRefs)}`, !!s.authSchemeRef && `auth ${names(graph, [s.authSchemeRef])}`);
      break;
    }
    case "principal":
      parts.push((doc as Principal).username && oneLine((doc as Principal).username!), !!(doc as Principal).roleRefs?.length && `roles ${names(graph, (doc as Principal).roleRefs)}`);
      break;
    case "role":
      parts.push(!!(doc as Role).entitlements?.length && oneLine((doc as Role).entitlements!.join(", ")));
      break;
    case "shape":
      parts.push((doc as unknown as Shape).kind, (doc as unknown as Shape).semantic);
      break;
    case "entity":
      parts.push(count((doc as Entity).fields?.length ?? 0, "field"));
      break;
    case "authScheme":
      parts.push((doc as AuthScheme).type, (doc as AuthScheme).sessionIdentifiers?.map((s) => `${s.location} ${s.name}`).join(", "));
      break;
    case "context":
      parts.push(`${(doc as Context).dimension} = ${oneLine((doc as Context).value)}`);
      break;
    case "control":
      parts.push((doc as Control).type, !!(doc as Control).technologyRef && names(graph, [(doc as Control).technologyRef!]));
      break;
    case "technology": {
      const t = doc as Technology;
      parts.push([t.product, t.version].filter(Boolean).join(" "), t.category);
      const at = [...(t.appliesTo?.targetScopeRefs ?? []), ...(t.appliesTo?.interfaceRefs ?? []), ...(t.appliesTo?.interactionRefs ?? [])];
      const where = [at.length ? names(graph, at) : "", ...(t.appliesTo?.parameters ?? []).map((p) => `parameter ${oneLine(p.parameter, 60)} of ${names(graph, [p.interactionRef])}`)].filter(Boolean).join(", ");
      parts.push(where ? `used by ${oneLine(where, 300)}` : "where it is used is not known");
      if (t.indicators?.length) parts.push(`seen: ${oneLine(t.indicators.map((i) => i.description).join("; "), 300)}`);
      break;
    }
    case "workflow":
      parts.push((doc as Workflow).standardFlow, count((doc as Workflow).steps.length, "step"));
      break;
    case "engagement": {
      const e = doc as Engagement;
      parts.push([e.startsOn, e.endsOn].filter(Boolean).join(" to "));
      if (e.outOfScope?.length) parts.push(`leaves out: ${oneLine(e.outOfScope.map((r) => r.reason ?? [...(r.groups ?? []), ...names(graph, [...(r.targetScopeRefs ?? []), ...(r.interfaceRefs ?? []), ...(r.interactionRefs ?? [])]).split(", ").filter(Boolean), r.urlPattern].filter(Boolean).join(", ")).join("; "), 300)}`);
      break;
    }
    case "finding": {
      const f = doc as Finding;
      parts.push(f.kind, f.severity, f.status, `on ${names(graph, f.targetRefs)}`);
      break;
    }
  }
  parts.push(verification(doc.provenance));
  return parts.filter(Boolean).join(" | ");
}

/** The object types a question can name, Observations included. */
export const TYPES = OBJECT_TYPES.map((t) => t.type) as [ObjectType, ...ObjectType[]];
